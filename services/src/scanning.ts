import {
  QUEUE_NAMES,
  ValidationError,
  createEnvelope,
  createQueue,
  sha256Hex,
  withTransaction,
  writeOutbox,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Scanning Service (port 3005, schema: scanning)
 * - SHA-256 dedupe per image and per batch (Scenario 7)
 * - Corrupt images -> scan-dlq + alert, never block the queue (Scenario 16)
 * - Unreadable sheets -> human review queue (Scenario 8)
 * - Out-of-order attendance reconciliation -> ABSENT_FLAGGED (Scenario 15)
 */
async function main() {
  const ctx = await createService('scanning', 'scanning');
  const dlqQueue = createQueue(QUEUE_NAMES.SCAN_DLQ, ctx.redis);

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS scanning.batches (
      batch_id      TEXT PRIMARY KEY,
      batch_sha256  TEXT NOT NULL UNIQUE,
      total_sheets  INTEGER NOT NULL,
      uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS scanning.sheets (
      sheet_id          TEXT PRIMARY KEY,
      batch_id          TEXT NOT NULL,
      candidate_id      TEXT NOT NULL,
      shift             INTEGER NOT NULL CHECK (shift IN (1, 2, 3)),
      sheet_image_hash  TEXT NOT NULL,
      status            TEXT NOT NULL CHECK (status IN ('SCORABLE', 'UNREADABLE', 'CORRUPT', 'ABSENT_FLAGGED', 'VOID')),
      responses         JSONB,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS scanning.attendance (
      candidate_id  TEXT PRIMARY KEY,
      present       BOOLEAN NOT NULL,
      recorded_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Idempotent, resumable batch upload (Scenario 7, 8, 16)
  ctx.app.post('/batches/upload', async (req, res, next) => {
    try {
      const { batchId, batchSha256, sheets } = req.body as {
        batchId: string;
        batchSha256?: string;
        sheets: Array<{
          sheetId: string;
          candidateId: string;
          shift: 1 | 2 | 3;
          imageSha256?: string;
          quality: 'READABLE' | 'UNREADABLE' | 'CORRUPT';
          responses?: Record<string, string> | null;
        }>;
      };
      if (!batchId || !Array.isArray(sheets)) throw new ValidationError('batchId and sheets required');

      const computedBatchHash =
        batchSha256 ?? sha256Hex(sheets.map((s) => s.imageSha256 ?? s.sheetId).join(':'));

      const summary = await withTransaction(ctx.pool, async (client) => {
        const dupBatch = await client.query(
          `SELECT batch_id FROM scanning.batches WHERE batch_sha256 = $1`,
          [computedBatchHash]
        );
        if (dupBatch.rowCount && dupBatch.rowCount > 0) {
          return { duplicateBatch: true, accepted: 0, reviewQueued: 0, corruptDlq: 0, skippedDuplicates: sheets.length };
        }

        await client.query(
          `INSERT INTO scanning.batches (batch_id, batch_sha256, total_sheets)
           VALUES ($1, $2, $3) ON CONFLICT (batch_id) DO NOTHING`,
          [batchId, computedBatchHash, sheets.length]
        );

        let accepted = 0;
        let reviewQueued = 0;
        let corruptDlq = 0;
        let skippedDuplicates = 0;

        for (const s of sheets) {
          const att = await client.query<{ present: boolean }>(
            `SELECT present FROM scanning.attendance WHERE candidate_id = $1`,
            [s.candidateId]
          );
          const isAbsent = att.rows[0]?.present === false;

          let status: 'SCORABLE' | 'UNREADABLE' | 'CORRUPT' | 'ABSENT_FLAGGED' = 'SCORABLE';
          if (s.quality === 'CORRUPT') status = 'CORRUPT';
          else if (s.quality === 'UNREADABLE') status = 'UNREADABLE';
          else if (isAbsent) status = 'ABSENT_FLAGGED';

          const hash = s.imageSha256 ?? sha256Hex(s.sheetId);
          const ins = await client.query(
            `INSERT INTO scanning.sheets (sheet_id, batch_id, candidate_id, shift, sheet_image_hash, status, responses)
             VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
             ON CONFLICT (sheet_id) DO NOTHING`,
            [s.sheetId, batchId, s.candidateId, s.shift, hash, status, s.responses ? JSON.stringify(s.responses) : null]
          );

          if (ins.rowCount === 0) {
            skippedDuplicates += 1;
            continue;
          }

          if (status === 'CORRUPT') {
            corruptDlq += 1;
            await dlqQueue.add('corrupt-sheet', { sheetId: s.sheetId, batchId, hash, reason: 'CORRUPT_IMAGE' });
            await writeOutbox(
              client,
              'scanning',
              createEnvelope({
                type: 'scanning.corrupt_sheet_alert',
                schemaVersion: 1,
                producer: 'scanning',
                occurredAt: ctx.clock.nowIso(),
                aggregateType: 'sheet',
                aggregateId: s.sheetId,
                payload: { sheetId: s.sheetId, batchId, candidateId: s.candidateId },
              })
            );
          } else if (status === 'UNREADABLE') {
            reviewQueued += 1;
          } else {
            accepted += 1;
          }
        }

        return { duplicateBatch: false, accepted, reviewQueued, corruptDlq, skippedDuplicates };
      });

      res.json({ batchId, batchSha256: computedBatchHash, ...summary });
    } catch (err) {
      next(err);
    }
  });

  // Late / out-of-order attendance upload (Scenario 15)
  ctx.app.post('/attendance', async (req, res, next) => {
    try {
      const { records } = req.body as { records: Array<{ candidateId: string; present: boolean }> };
      if (!Array.isArray(records)) throw new ValidationError('records array required');

      let flaggedSheets = 0;
      await withTransaction(ctx.pool, async (client) => {
        for (const r of records) {
          await client.query(
            `INSERT INTO scanning.attendance (candidate_id, present)
             VALUES ($1, $2)
             ON CONFLICT (candidate_id) DO UPDATE SET present = EXCLUDED.present, recorded_at = NOW()`,
            [r.candidateId, r.present]
          );
          if (!r.present) {
            const upd = await client.query(
              `UPDATE scanning.sheets SET status = 'ABSENT_FLAGGED'
               WHERE candidate_id = $1 AND status = 'SCORABLE'`,
              [r.candidateId]
            );
            flaggedSheets += upd.rowCount ?? 0;
          }
        }
      });

      res.json({ ok: true, records: records.length, flaggedSheets });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/review-queue', async (_req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT sheet_id, batch_id, candidate_id, shift, status, created_at
         FROM scanning.sheets WHERE status = 'UNREADABLE' ORDER BY created_at ASC`
      );
      res.json({ count: rows.length, items: rows });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.post('/review-queue/:sheetId/resolve', async (req, res, next) => {
    try {
      const { status, responses } = req.body as { status: 'SCORABLE' | 'VOID'; responses?: Record<string, string> };
      const upd = await ctx.pool.query(
        `UPDATE scanning.sheets SET status = $2, responses = COALESCE($3::jsonb, responses)
         WHERE sheet_id = $1 RETURNING sheet_id, status`,
        [req.params.sheetId, status, responses ? JSON.stringify(responses) : null]
      );
      if (upd.rowCount === 0) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      res.json(upd.rows[0]);
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/sheets', async (_req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(`SELECT * FROM scanning.sheets ORDER BY created_at ASC`);
      res.json({ sheets: rows });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3005));
}

void main();
