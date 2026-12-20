import crypto from 'node:crypto';
import {
  normaliseAndRank,
  scoreBatch,
  type CandidateSheet,
} from '@parikshahub/domain';
import {
  ValidationError,
  createEnvelope,
  withTransaction,
  writeOutbox,
  type KeyItem,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Scoring Service (port 3006, schema: scoring)
 * Enforces Invariants 4 & 5 in PostgreSQL:
 * - UNIQUE(sheet_id, key_version) prevents double-scoring
 * - Every score row stores (sheet_id, sheet_image_hash, key_version, norm_version)
 * - Rescoring saga persisted in scoring.rescore_sagas (resumable after worker crash)
 * - Merit list rebuildable identically from persisted scores (Scenario 18)
 */
async function main() {
  const ctx = await createService('scoring', 'scoring');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS scoring.answer_keys (
      key_version  INTEGER NOT NULL,
      shift        INTEGER NOT NULL CHECK (shift IN (1, 2, 3)),
      items        JSONB NOT NULL,
      is_final     BOOLEAN NOT NULL DEFAULT FALSE,
      reason       TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (key_version, shift)
    );

    CREATE TABLE IF NOT EXISTS scoring.scores (
      sheet_id          TEXT NOT NULL,
      candidate_id      TEXT NOT NULL,
      dob               TEXT NOT NULL,
      shift             INTEGER NOT NULL,
      sheet_image_hash  TEXT NOT NULL,
      key_version       INTEGER NOT NULL,
      norm_version      INTEGER,
      raw_marks         TEXT NOT NULL,
      normalised_marks  TEXT,
      correct_count     INTEGER NOT NULL,
      wrong_count       INTEGER NOT NULL,
      blank_count       INTEGER NOT NULL,
      dropped_count     INTEGER NOT NULL,
      scored_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (sheet_id, key_version)
    );

    CREATE TABLE IF NOT EXISTS scoring.merit_list (
      norm_version      INTEGER NOT NULL,
      rank              INTEGER NOT NULL,
      candidate_id      TEXT NOT NULL,
      sheet_id          TEXT NOT NULL,
      shift             INTEGER NOT NULL,
      key_version       INTEGER NOT NULL,
      raw_marks         TEXT NOT NULL,
      normalised_marks  TEXT NOT NULL,
      wrong_count       INTEGER NOT NULL,
      PRIMARY KEY (norm_version, candidate_id)
    );

    CREATE TABLE IF NOT EXISTS scoring.rescore_sagas (
      saga_id          UUID PRIMARY KEY,
      old_key_version  INTEGER NOT NULL,
      new_key_version  INTEGER NOT NULL,
      state            TEXT NOT NULL CHECK (state IN ('PENDING', 'RESCORING', 'NORMALISING', 'COMPLETED', 'FAILED')),
      reason           TEXT NOT NULL,
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  ctx.app.post('/keys', async (req, res, next) => {
    try {
      const { keyVersion, shift, items, isFinal = false, reason = 'Initial key' } = req.body as {
        keyVersion: number;
        shift: 1 | 2 | 3;
        items: KeyItem[];
        isFinal?: boolean;
        reason?: string;
      };
      if (!keyVersion || !shift || !Array.isArray(items)) {
        throw new ValidationError('keyVersion, shift, and items required');
      }
      await ctx.pool.query(
        `INSERT INTO scoring.answer_keys (key_version, shift, items, is_final, reason)
         VALUES ($1,$2,$3::jsonb,$4,$5)
         ON CONFLICT (key_version, shift) DO UPDATE SET items = EXCLUDED.items, is_final = EXCLUDED.is_final, reason = EXCLUDED.reason`,
        [keyVersion, shift, JSON.stringify(items), isFinal, reason]
      );
      res.status(201).json({ ok: true, keyVersion, shift, isFinal });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.post('/score-batch', async (req, res, next) => {
    try {
      const { keyVersion, normVersion = 1, sheets } = req.body as {
        keyVersion: number;
        normVersion?: number;
        sheets: CandidateSheet[];
      };
      if (!keyVersion || !Array.isArray(sheets)) throw new ValidationError('keyVersion and sheets required');

      const keysRes = await ctx.pool.query<{ shift: number; items: KeyItem[] }>(
        `SELECT shift, items FROM scoring.answer_keys WHERE key_version = $1`,
        [keyVersion]
      );
      const keyByShift: Record<number, KeyItem[]> = {};
      for (const row of keysRes.rows) keyByShift[row.shift] = row.items;

      const scored = scoreBatch(sheets, keyByShift, keyVersion);
      const merit = normaliseAndRank(scored, normVersion);

      await withTransaction(ctx.pool, async (client) => {
        for (const e of merit.entries) {
          await client.query(
            `INSERT INTO scoring.scores
               (sheet_id, candidate_id, dob, shift, sheet_image_hash, key_version, norm_version,
                raw_marks, normalised_marks, correct_count, wrong_count, blank_count, dropped_count)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
             ON CONFLICT (sheet_id, key_version) DO UPDATE
               SET norm_version = EXCLUDED.norm_version, normalised_marks = EXCLUDED.normalised_marks`,
            [
              e.sheetId, e.candidateId, e.dob, e.shift, e.sheetImageHash,
              e.keyVersion, normVersion, e.rawMarks, e.normalisedMarks ?? e.rawMarks,
              e.correctCount, e.wrongCount, e.blankCount, e.droppedCount,
            ]
          );
          await client.query(
            `INSERT INTO scoring.merit_list
               (norm_version, rank, candidate_id, sheet_id, shift, key_version, raw_marks, normalised_marks, wrong_count)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (norm_version, candidate_id) DO UPDATE
               SET rank = EXCLUDED.rank, raw_marks = EXCLUDED.raw_marks, normalised_marks = EXCLUDED.normalised_marks`,
            [
              normVersion, e.rank ?? 0, e.candidateId, e.sheetId, e.shift,
              e.keyVersion, e.rawMarks, e.normalisedMarks ?? e.rawMarks, e.wrongCount,
            ]
          );
        }

        await writeOutbox(
          client,
          'scoring',
          createEnvelope({
            type: 'scoring.merit_computed',
            schemaVersion: 1,
            producer: 'scoring',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'merit',
            aggregateId: `norm-v${normVersion}`,
            payload: { keyVersion, normVersion, count: merit.entries.length, overall: merit.overall },
          })
        );
      });

      res.json({ keyVersion, normVersion, scoredCount: merit.entries.length, overall: merit.overall, merit: merit.entries });
    } catch (err) {
      next(err);
    }
  });

  // Delete & rebuild merit list from persisted scores history (Scenario 18)
  ctx.app.post('/merit/rebuild', async (req, res, next) => {
    try {
      const { keyVersion = 1, normVersion = 1 } = req.body as { keyVersion?: number; normVersion?: number };

      const rebuilt = await withTransaction(ctx.pool, async (client) => {
        await client.query(`DELETE FROM scoring.merit_list WHERE norm_version = $1`, [normVersion]);
        const { rows } = await client.query<{
          sheet_id: string;
          candidate_id: string;
          dob: string;
          shift: 1 | 2 | 3;
          sheet_image_hash: string;
          key_version: number;
          raw_marks: string;
          correct_count: number;
          wrong_count: number;
          blank_count: number;
          dropped_count: number;
        }>(`SELECT * FROM scoring.scores WHERE key_version = $1 ORDER BY candidate_id ASC`, [keyVersion]);

        const merit = normaliseAndRank(
          rows.map((r) => ({
            sheetId: r.sheet_id,
            candidateId: r.candidate_id,
            dob: r.dob,
            shift: r.shift,
            sheetImageHash: r.sheet_image_hash,
            keyVersion: r.key_version,
            rawMarks: r.raw_marks,
            correctCount: r.correct_count,
            wrongCount: r.wrong_count,
            blankCount: r.blank_count,
            droppedCount: r.dropped_count,
          })),
          normVersion
        );

        for (const e of merit.entries) {
          await client.query(
            `INSERT INTO scoring.merit_list
               (norm_version, rank, candidate_id, sheet_id, shift, key_version, raw_marks, normalised_marks, wrong_count)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [normVersion, e.rank ?? 0, e.candidateId, e.sheetId, e.shift, e.keyVersion, e.rawMarks, e.normalisedMarks ?? e.rawMarks, e.wrongCount]
          );
        }
        return merit.entries;
      });

      res.json({ ok: true, normVersion, count: rebuilt.length, merit: rebuilt });
    } catch (err) {
      next(err);
    }
  });

  // Rescoring saga start (persisted state for crash resumability - Scenario 10 & 11)
  ctx.app.post('/sagas/rescore', async (req, res, next) => {
    try {
      const { oldKeyVersion, newKeyVersion, reason } = req.body as {
        oldKeyVersion: number;
        newKeyVersion: number;
        reason: string;
      };
      const sagaId = crypto.randomUUID();
      await ctx.pool.query(
        `INSERT INTO scoring.rescore_sagas (saga_id, old_key_version, new_key_version, state, reason)
         VALUES ($1,$2,$3,'PENDING',$4)`,
        [sagaId, oldKeyVersion, newKeyVersion, reason]
      );
      res.status(202).json({ sagaId, state: 'PENDING', oldKeyVersion, newKeyVersion, reason });
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/merit/:normVersion', async (req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT * FROM scoring.merit_list WHERE norm_version = $1 ORDER BY rank ASC`,
        [Number(req.params.normVersion)]
      );
      res.json({ merit: rows });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3006));
}

void main();
