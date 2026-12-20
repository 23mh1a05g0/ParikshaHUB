import {
  signDepartmentWebhook,
  withTransaction,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Department Gateway Service (port 3009, schema: department_gateway)
 * - Per-department monotonic sequence numbers
 * - HMAC-SHA256 signed webhook push delivery with retry-safe catch-up
 * - Pull endpoint: GET /feeds/:deptId?afterSeq=N (Scenario 14)
 */
async function main() {
  const ctx = await createService('department-gateway', 'department_gateway');
  const sharedSecret = process.env.DEPT_WEBHOOK_SECRET ?? 'dept-dev-secret-change-in-prod';

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS department_gateway.dept_events (
      dept_id       TEXT NOT NULL,
      seq           BIGINT NOT NULL,
      event_type    TEXT NOT NULL,
      payload       JSONB NOT NULL,
      delivered_at  TIMESTAMPTZ,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (dept_id, seq)
    );
  `);

  ctx.app.post('/emit', async (req, res, next) => {
    try {
      const { deptId, eventType, payload } = req.body as {
        deptId: string;
        eventType: string;
        payload: Record<string, unknown>;
      };

      const record = await withTransaction(ctx.pool, async (client) => {
        const seqRes = await client.query<{ next_seq: string }>(
          `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
           FROM department_gateway.dept_events WHERE dept_id = $1`,
          [deptId]
        );
        const seq = Number(seqRes.rows[0]!.next_seq);
        await client.query(
          `INSERT INTO department_gateway.dept_events (dept_id, seq, event_type, payload)
           VALUES ($1,$2,$3,$4::jsonb)`,
          [deptId, seq, eventType, JSON.stringify(payload)]
        );
        return { deptId, seq, eventType, payload };
      });

      // Attempt immediate signed webhook push (failures leave delivered_at NULL for catch-up/retry)
      const timestamp = ctx.clock.nowIso();
      const rawBody = JSON.stringify(record);
      const signature = signDepartmentWebhook(sharedSecret, timestamp, record.seq, rawBody);
      let delivered = false;

      try {
        const pushRes = await fetch(`${ctx.config.simulators.dept}/webhook/${encodeURIComponent(deptId)}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-pariksha-timestamp': timestamp,
            'x-pariksha-seq': String(record.seq),
            'x-pariksha-signature': signature,
          },
          body: rawBody,
        });
        if (pushRes.ok) {
          delivered = true;
          await ctx.pool.query(
            `UPDATE department_gateway.dept_events SET delivered_at = NOW() WHERE dept_id = $1 AND seq = $2`,
            [deptId, record.seq]
          );
        }
      } catch {
        ctx.logger.warn('dept_webhook_deferred_for_catchup', { deptId, seq: record.seq });
      }

      res.status(201).json({ ...record, delivered });
    } catch (err) {
      next(err);
    }
  });

  // Pull catch-up feed for departments recovering from downtime (Scenario 14)
  ctx.app.get('/feeds/:deptId', async (req, res, next) => {
    try {
      const afterSeq = Number(req.query.afterSeq ?? 0);
      const { rows } = await ctx.pool.query(
        `SELECT dept_id, seq, event_type, payload, delivered_at, created_at
         FROM department_gateway.dept_events
         WHERE dept_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [req.params.deptId, afterSeq]
      );
      res.json({ deptId: req.params.deptId, afterSeq, count: rows.length, events: rows });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3009));
}

void main();
