import {
  PreconditionFailedError,
  ValidationError,
  createEnvelope,
  withTransaction,
  writeOutbox,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Results Read-Model Service (port 3007, schema: results)
 * - Serves candidate lookups ONLY from its own DB + Redis cache (survives scoring down! S12)
 * - Results are staged hidden; go-live is ONE atomic flip of publication_pointer gated by Clock
 * - Corrections create a new numbered revision with a mandatory reason (Invariant 7, S14)
 */
async function main() {
  const ctx = await createService('results', 'results');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS results.revisions (
      revision_no   INTEGER PRIMARY KEY,
      norm_version  INTEGER NOT NULL,
      key_version   INTEGER NOT NULL,
      status        TEXT NOT NULL CHECK (status IN ('STAGED', 'PUBLISHED')),
      reason        TEXT NOT NULL CHECK (length(trim(reason)) > 0),
      go_live_at    TIMESTAMPTZ NOT NULL,
      published_at  TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS results.publication_pointer (
      id                  INTEGER PRIMARY KEY CHECK (id = 1),
      active_revision_no  INTEGER NOT NULL REFERENCES results.revisions(revision_no),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS results.candidate_results (
      revision_no       INTEGER NOT NULL,
      candidate_id      TEXT NOT NULL,
      rank              INTEGER NOT NULL,
      raw_marks         TEXT NOT NULL,
      normalised_marks  TEXT NOT NULL,
      old_marks         TEXT,
      change_reason     TEXT,
      PRIMARY KEY (revision_no, candidate_id)
    );
  `);

  ctx.app.post('/revisions/stage', async (req, res, next) => {
    try {
      const { revisionNo, normVersion, keyVersion, reason, goLiveAt, rows } = req.body as {
        revisionNo: number;
        normVersion: number;
        keyVersion: number;
        reason: string;
        goLiveAt: string;
        rows: Array<{
          candidateId: string;
          rank: number;
          rawMarks: string;
          normalisedMarks: string;
          oldMarks?: string;
          changeReason?: string;
        }>;
      };
      if (!revisionNo || !reason?.trim() || !goLiveAt || !Array.isArray(rows)) {
        throw new ValidationError('revisionNo, non-empty reason, goLiveAt, and rows required');
      }

      await withTransaction(ctx.pool, async (client) => {
        await client.query(
          `INSERT INTO results.revisions (revision_no, norm_version, key_version, status, reason, go_live_at)
           VALUES ($1,$2,$3,'STAGED',$4,$5)
           ON CONFLICT (revision_no) DO UPDATE SET reason = EXCLUDED.reason, go_live_at = EXCLUDED.go_live_at`,
          [revisionNo, normVersion, keyVersion, reason.trim(), goLiveAt]
        );
        for (const r of rows) {
          await client.query(
            `INSERT INTO results.candidate_results
               (revision_no, candidate_id, rank, raw_marks, normalised_marks, old_marks, change_reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (revision_no, candidate_id) DO UPDATE
               SET rank = EXCLUDED.rank, raw_marks = EXCLUDED.raw_marks,
                   normalised_marks = EXCLUDED.normalised_marks, old_marks = EXCLUDED.old_marks,
                   change_reason = EXCLUDED.change_reason`,
            [revisionNo, r.candidateId, r.rank, r.rawMarks, r.normalisedMarks, r.oldMarks ?? null, r.changeReason ?? null]
          );
        }
      });

      res.status(201).json({ ok: true, revisionNo, status: 'STAGED', stagedRows: rows.length });
    } catch (err) {
      next(err);
    }
  });

  // Atomic go-live flip gated by injectable Clock (Invariant 6, Scenario 12 & 14)
  ctx.app.post('/revisions/:revisionNo/publish', async (req, res, next) => {
    try {
      const revisionNo = Number(req.params.revisionNo);
      const result = await withTransaction(ctx.pool, async (client) => {
        const revRes = await client.query<{ revision_no: number; go_live_at: Date; reason: string }>(
          `SELECT revision_no, go_live_at, reason FROM results.revisions WHERE revision_no = $1`,
          [revisionNo]
        );
        const rev = revRes.rows[0];
        if (!rev) throw new ValidationError(`Revision ${revisionNo} not found`);
        if (rev.go_live_at.getTime() > ctx.clock.nowMs()) {
          throw new PreconditionFailedError(
            `Cannot publish before go_live_at (${rev.go_live_at.toISOString()}); clock is ${ctx.clock.nowIso()}`
          );
        }

        await client.query(
          `UPDATE results.revisions SET status = 'PUBLISHED', published_at = $2 WHERE revision_no = $1`,
          [revisionNo, ctx.clock.nowIso()]
        );
        await client.query(
          `INSERT INTO results.publication_pointer (id, active_revision_no, updated_at)
           VALUES (1, $1, NOW())
           ON CONFLICT (id) DO UPDATE SET active_revision_no = EXCLUDED.active_revision_no, updated_at = NOW()`,
          [revisionNo]
        );

        await writeOutbox(
          client,
          'results',
          createEnvelope({
            type: 'results.published',
            schemaVersion: 2,
            producer: 'results',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'revision',
            aggregateId: String(revisionNo),
            payload: { revisionNo, revisionReason: rev.reason },
          })
        );

        return { ok: true, activeRevisionNo: revisionNo, publishedAt: ctx.clock.nowIso(), reason: rev.reason };
      });

      // Invalidate active pointer cache in Redis
      await ctx.redis.del('results:active_revision').catch(() => {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // High-speed public/candidate result lookup (touches ONLY read-model DB + Redis, never scoring!)
  ctx.app.get('/lookup/:candidateId', async (req, res, next) => {
    try {
      const candidateId = String(req.params.candidateId);
      let activeRevStr = await ctx.redis.get('results:active_revision').catch(() => null);
      if (!activeRevStr) {
        const ptr = await ctx.pool.query<{ active_revision_no: number }>(
          `SELECT active_revision_no FROM results.publication_pointer WHERE id = 1`
        );
        if (!ptr.rows[0]) {
          res.status(404).json({ error: 'NOT_PUBLISHED_YET' });
          return;
        }
        activeRevStr = String(ptr.rows[0].active_revision_no);
        await ctx.redis.set('results:active_revision', activeRevStr, 'EX', 10).catch(() => {});
      }

      const activeRev = Number(activeRevStr);
      const cacheKey = `results:r${activeRev}:${candidateId}`;
      const cached = await ctx.redis.get(cacheKey).catch(() => null);
      if (cached) {
        res.setHeader('x-cache', 'HIT');
        res.json(JSON.parse(cached));
        return;
      }

      const { rows } = await ctx.pool.query(
        `SELECT r.revision_no, r.candidate_id, r.rank, r.raw_marks, r.normalised_marks, r.old_marks, r.change_reason, rev.reason AS revision_reason
         FROM results.candidate_results r
         JOIN results.revisions rev ON rev.revision_no = r.revision_no
         WHERE r.revision_no = $1 AND r.candidate_id = $2`,
        [activeRev, candidateId]
      );
      if (!rows[0]) {
        res.status(404).json({ error: 'RESULT_NOT_FOUND' });
        return;
      }

      await ctx.redis.set(cacheKey, JSON.stringify(rows[0]), 'EX', 30).catch(() => {});
      res.setHeader('x-cache', 'MISS');
      res.json(rows[0]);
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3007));
}

void main();
