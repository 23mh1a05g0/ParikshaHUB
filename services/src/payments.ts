import crypto from 'node:crypto';
import {
  EXAM_FEE_PAISE,
  OBJECTION_FEE_PAISE,
  ValidationError,
  createEnvelope,
  outgoingTraceHeaders,
  withTransaction,
  writeOutbox,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Payments Service (port 3002, schema: payments)
 * Enforces Invariant 1 in PostgreSQL:
 * - Partial UNIQUE index allows at most one SUCCEEDED EXAM_FEE per applicant.
 * - UNIQUE(objection_id) on succeeded refunds prevents double refund.
 * - Gateway STATUS QUERY is authoritative; callbacks only trigger re-check (ADR-002).
 */
async function main() {
  const ctx = await createService('payments', 'payments');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS payments.payments (
      id               UUID PRIMARY KEY,
      applicant_id     TEXT NOT NULL,
      purpose          TEXT NOT NULL CHECK (purpose IN ('EXAM_FEE', 'OBJECTION_FEE')),
      objection_id     TEXT,
      amount_paise     INTEGER NOT NULL CHECK (amount_paise >= 0),
      idempotency_key  TEXT NOT NULL UNIQUE,
      gateway_tx_id    TEXT,
      status           TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'WAIVED')),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- DB-enforced Invariant 1: at most ONE SUCCEEDED exam fee per applicant
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_payments_succeeded_exam_fee
      ON payments.payments (applicant_id)
      WHERE purpose = 'EXAM_FEE' AND status = 'SUCCEEDED';

    CREATE TABLE IF NOT EXISTS payments.refunds (
      id            UUID PRIMARY KEY,
      objection_id  TEXT NOT NULL UNIQUE,
      applicant_id  TEXT NOT NULL,
      amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
      status        TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  async function reconcileFromGateway(idempotencyKey: string): Promise<{ status: string; txId?: string }> {
    const res = await fetch(`${ctx.config.simulators.payment}/status/${encodeURIComponent(idempotencyKey)}`, {
      headers: outgoingTraceHeaders(),
    });
    if (!res.ok) return { status: 'PENDING' };
    const data = (await res.json()) as { status: 'SUCCEEDED' | 'FAILED' | 'PENDING'; txId: string };

    await withTransaction(ctx.pool, async (client) => {
      const existing = await client.query<{
        id: string;
        applicant_id: string;
        purpose: string;
        objection_id: string | null;
        amount_paise: number;
        status: string;
      }>(
        `SELECT id, applicant_id, purpose, objection_id, amount_paise, status
         FROM payments.payments WHERE idempotency_key = $1 FOR UPDATE`,
        [idempotencyKey]
      );
      const row = existing.rows[0];
      if (!row || row.status === 'SUCCEEDED') return;

      if (data.status === 'SUCCEEDED') {
        await client.query(
          `UPDATE payments.payments SET status = 'SUCCEEDED', gateway_tx_id = $2, updated_at = NOW() WHERE id = $1`,
          [row.id, data.txId]
        );
        await writeOutbox(
          client,
          'payments',
          createEnvelope({
            type: 'payments.succeeded',
            schemaVersion: 1,
            producer: 'payments',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'payment',
            aggregateId: row.id,
            payload: {
              paymentId: row.id,
              applicantId: row.applicant_id,
              purpose: row.purpose,
              objectionId: row.objection_id,
              amountPaise: row.amount_paise,
              gatewayTxId: data.txId,
            },
          })
        );
      } else if (data.status === 'FAILED') {
        await client.query(
          `UPDATE payments.payments SET status = 'FAILED', gateway_tx_id = $2, updated_at = NOW() WHERE id = $1`,
          [row.id, data.txId]
        );
      }
    });

    return { status: data.status, txId: data.txId };
  }

  ctx.app.post('/fees/pay', async (req, res, next) => {
    try {
      const { applicantId, waived = false, idempotencyKey } = req.body as {
        applicantId?: string;
        waived?: boolean;
        idempotencyKey?: string;
      };
      if (!applicantId) throw new ValidationError('applicantId required');

      const idemKey = idempotencyKey ?? `fee:${applicantId}`;

      // Check existing succeeded fee first (fast path)
      const already = await ctx.pool.query(
        `SELECT id, status, amount_paise, idempotency_key FROM payments.payments
         WHERE applicant_id = $1 AND purpose = 'EXAM_FEE' AND status IN ('SUCCEEDED', 'WAIVED')`,
        [applicantId]
      );
      if (already.rows[0]) {
        res.status(200).json({ ...already.rows[0], duplicate: true });
        return;
      }

      const paymentId = crypto.randomUUID();
      const status = waived ? 'WAIVED' : 'PENDING';
      const amountPaise = waived ? 0 : EXAM_FEE_PAISE;

      await ctx.pool.query(
        `INSERT INTO payments.payments (id, applicant_id, purpose, amount_paise, idempotency_key, status)
         VALUES ($1, $2, 'EXAM_FEE', $3, $4, $5)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [paymentId, applicantId, amountPaise, idemKey, status]
      );

      if (waived) {
        res.status(200).json({ id: paymentId, status: 'WAIVED', amountPaise: 0 });
        return;
      }

      // Call payment gateway simulator (may timeout -> reconcile via authoritative status query!)
      try {
        const gwRes = await fetch(`${ctx.config.simulators.payment}/charge`, {
          method: 'POST',
          headers: outgoingTraceHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({
            idempotencyKey: idemKey,
            amountPaise,
            callbackUrl: `${ctx.config.services.payments}/webhooks/gateway`,
          }),
          signal: AbortSignal.timeout(1500),
        });
        if (gwRes.ok) {
          const reconciled = await reconcileFromGateway(idemKey);
          res.status(200).json({ idempotencyKey: idemKey, ...reconciled });
          return;
        }
      } catch {
        ctx.logger.warn('payment_gateway_timeout_reconciling', { applicantId, idemKey });
      }

      const reconciled = await reconcileFromGateway(idemKey);
      res.status(202).json({ idempotencyKey: idemKey, reconciledAfterTimeout: true, ...reconciled });
    } catch (err) {
      next(err);
    }
  });

  // Callback NEVER directly marks payment SUCCEEDED — only triggers authoritative status re-check!
  ctx.app.post('/webhooks/gateway', async (req, res, next) => {
    try {
      const { idempotencyKey } = req.body as { idempotencyKey?: string };
      if (!idempotencyKey) throw new ValidationError('idempotencyKey required');
      const reconciled = await reconcileFromGateway(idempotencyKey);
      res.status(200).json({ ok: true, reconciled });
    } catch (err) {
      next(err);
    }
  });

  // Refund an upheld objection EXACTLY ONCE (DB UNIQUE on objection_id)
  ctx.app.post('/objections/:objectionId/refund', async (req, res, next) => {
    try {
      const objectionId = String(req.params.objectionId);
      const { applicantId } = req.body as { applicantId?: string };
      if (!applicantId) throw new ValidationError('applicantId required');

      const out = await withTransaction(ctx.pool, async (client) => {
        const id = crypto.randomUUID();
        const ins = await client.query(
          `INSERT INTO payments.refunds (id, objection_id, applicant_id, amount_paise, status)
           VALUES ($1, $2, $3, $4, 'SUCCEEDED')
           ON CONFLICT (objection_id) DO NOTHING
           RETURNING id, objection_id, amount_paise, status`,
          [id, objectionId, applicantId, OBJECTION_FEE_PAISE]
        );
        if (ins.rowCount === 0) {
          const existing = await client.query(
            `SELECT id, objection_id, amount_paise, status FROM payments.refunds WHERE objection_id = $1`,
            [objectionId]
          );
          return { ...existing.rows[0], duplicate: true };
        }
        await writeOutbox(
          client,
          'payments',
          createEnvelope({
            type: 'payments.objection_refunded',
            schemaVersion: 1,
            producer: 'payments',
            occurredAt: ctx.clock.nowIso(),
            aggregateType: 'objection',
            aggregateId: objectionId,
            payload: { refundId: id, objectionId, applicantId, amountPaise: OBJECTION_FEE_PAISE },
          })
        );
        return { ...ins.rows[0], duplicate: false };
      });

      res.json(out);
    } catch (err) {
      next(err);
    }
  });

  ctx.app.get('/payments/:applicantId', async (req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT * FROM payments.payments WHERE applicant_id = $1 ORDER BY created_at DESC`,
        [req.params.applicantId]
      );
      res.json({ payments: rows });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3002));
}

void main();
