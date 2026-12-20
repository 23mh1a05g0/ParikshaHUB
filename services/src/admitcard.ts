import crypto from 'node:crypto';
import {
  QUEUE_NAMES,
  ValidationError,
  createEnvelope,
  createQueue,
  signQrToken,
  verifyQrToken,
  withTransaction,
  writeOutbox,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Admit Card Service (port 3004, schema: admitcard)
 * - Priority lanes: urgent (photo update / centre cancellation) vs bulk
 * - Enforces Invariant 8 in PostgreSQL: partial UNIQUE(candidate_id) WHERE status = 'VALID'
 * - Public QR verify returns ONLY status (VALID/REPLACED/WITHDRAWN) + non-personal metadata
 */
async function main() {
  const ctx = await createService('admitcard', 'admitcard');
  const urgentQueue = createQueue(QUEUE_NAMES.ADMITCARD_URGENT, ctx.redis);
  const bulkQueue = createQueue(QUEUE_NAMES.ADMITCARD_BULK, ctx.redis);

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS admitcard.cards (
      id              UUID PRIMARY KEY,
      candidate_id    TEXT NOT NULL,
      version         INTEGER NOT NULL,
      centre_id       TEXT NOT NULL,
      shift           INTEGER NOT NULL,
      photo_version   INTEGER NOT NULL DEFAULT 1,
      object_key      TEXT NOT NULL,
      qr_token        TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('PENDING', 'VALID', 'REPLACED', 'WITHDRAWN')),
      queue_priority  TEXT NOT NULL CHECK (queue_priority IN ('URGENT', 'BULK')) DEFAULT 'BULK',
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (candidate_id, version)
    );

    -- DB-enforced Invariant 8: at most ONE VALID admit card per candidate at any instant
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_admitcard_one_valid
      ON admitcard.cards (candidate_id) WHERE status = 'VALID';
  `);

  async function enqueueGeneration(
    candidateId: string,
    centreId: string,
    shift: number,
    photoVersion: number,
    urgent: boolean
  ) {
    const out = await withTransaction(ctx.pool, async (client) => {
      const latest = await client.query<{ max_ver: number | null }>(
        `SELECT MAX(version) AS max_ver FROM admitcard.cards WHERE candidate_id = $1`,
        [candidateId]
      );
      const version = (latest.rows[0]?.max_ver ?? 0) + 1;
      const cardId = crypto.randomUUID();
      const objectKey = `cards/${candidateId}/v${version}.pdf`;
      const qrToken = signQrToken({ cardId, candidateId, version }, ctx.config.qrSigningSecret);

      // Immediately mark any previous VALID card as REPLACED (Invariant 8!)
      await client.query(
        `UPDATE admitcard.cards SET status = 'REPLACED' WHERE candidate_id = $1 AND status = 'VALID'`,
        [candidateId]
      );

      await client.query(
        `INSERT INTO admitcard.cards (id, candidate_id, version, centre_id, shift, photo_version, object_key, qr_token, status, queue_priority)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'VALID',$9)`,
        [cardId, candidateId, version, centreId, shift, photoVersion, objectKey, qrToken, urgent ? 'URGENT' : 'BULK']
      );

      await writeOutbox(
        client,
        'admitcard',
        createEnvelope({
          type: 'admitcard.issued',
          schemaVersion: 1,
          producer: 'admitcard',
          occurredAt: ctx.clock.nowIso(),
          aggregateType: 'admitcard',
          aggregateId: cardId,
          payload: { cardId, candidateId, version, centreId, shift, photoVersion, urgent },
        })
      );

      return { cardId, candidateId, version, objectKey, qrToken, status: 'VALID', queuePriority: urgent ? 'URGENT' : 'BULK' };
    });

    const targetQueue = urgent ? urgentQueue : bulkQueue;
    await targetQueue.add(
      urgent ? 'generate-urgent' : 'generate-bulk',
      { cardId: out.cardId, candidateId, version: out.version, objectKey: out.objectKey },
      { jobId: `${candidateId}-v${out.version}`, priority: urgent ? 1 : 10 }
    );
    return out;
  }

  ctx.app.post('/cards/bulk', async (req, res, next) => {
    try {
      const { items } = req.body as {
        items: Array<{ candidateId: string; centreId: string; shift: number; photoVersion?: number }>;
      };
      if (!Array.isArray(items)) throw new ValidationError('items array required');
      const created = [];
      for (const item of items) {
        created.push(await enqueueGeneration(item.candidateId, item.centreId, item.shift, item.photoVersion ?? 1, false));
      }
      res.status(202).json({ count: created.length, lane: 'BULK' });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.post('/cards/:candidateId/reissue', async (req, res, next) => {
    try {
      const candidateId = String(req.params.candidateId);
      const { centreId = 'C1', shift = 1, photoVersion = 2 } = req.body as {
        centreId?: string;
        shift?: number;
        photoVersion?: number;
      };
      const card = await enqueueGeneration(candidateId, centreId, shift, photoVersion, true);
      res.status(201).json({ ...card, lane: 'URGENT' });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/cards/:candidateId/status', async (req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT id, candidate_id, version, centre_id, shift, photo_version, status, queue_priority, object_key, qr_token
         FROM admitcard.cards WHERE candidate_id = $1 ORDER BY version DESC LIMIT 1`,
        [req.params.candidateId]
      );
      if (!rows[0]) {
        res.json({ candidateId: req.params.candidateId, status: 'QUEUED', queuePosition: 1 });
        return;
      }
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  // Public QR verification endpoint — returns NO personal details (Privacy / Invariant 8)
  ctx.app.get('/verify', async (req, res, next) => {
    try {
      const token = String(req.query.token ?? '');
      const parsed = verifyQrToken(token, ctx.config.qrSigningSecret);
      if (!parsed) {
        res.status(400).json({ valid: false, status: 'INVALID_SIGNATURE' });
        return;
      }
      const { rows } = await ctx.pool.query<{ status: string; version: number; centre_id: string; shift: number }>(
        `SELECT status, version, centre_id, shift FROM admitcard.cards WHERE id = $1`,
        [parsed.cardId]
      );
      const card = rows[0];
      if (!card) {
        res.status(404).json({ valid: false, status: 'NOT_FOUND' });
        return;
      }
      res.json({
        valid: card.status === 'VALID',
        status: card.status,
        version: card.version,
        centreId: card.centre_id,
        shift: card.shift,
      });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3004));
}

void main();
