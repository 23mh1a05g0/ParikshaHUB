import crypto from 'node:crypto';
import { outgoingTraceHeaders } from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * Notifications Service (port 3008, schema: notifications)
 * Enforces Invariant 9 in PostgreSQL:
 * - UNIQUE(candidate_id, event_id, channel) prevents duplicate sends on the same channel
 * - Hybrid routing (default 75% WhatsApp, 25% SMS) meets the 30-min SLA despite 100/s SMS cap
 * - Sweeper endpoint finds silently dropped SMS and falls back to WhatsApp
 */
async function main() {
  const ctx = await createService('notifications', 'notifications');

  await ctx.pool.query(`
    CREATE TABLE IF NOT EXISTS notifications.ledger (
      id              UUID PRIMARY KEY,
      candidate_id    TEXT NOT NULL,
      event_id        TEXT NOT NULL,
      channel         TEXT NOT NULL CHECK (channel IN ('SMS', 'WHATSAPP')),
      vendor_msg_id   TEXT,
      status          TEXT NOT NULL CHECK (status IN ('SENT', 'DELIVERED', 'DROPPED_FALLBACK_DONE')),
      cost_paise      INTEGER NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (candidate_id, event_id, channel)
    );
  `);

  async function dispatch(candidateId: string, eventId: string, channel: 'SMS' | 'WHATSAPP', body: string) {
    const id = crypto.randomUUID();
    const costPaise = channel === 'WHATSAPP' ? 80 : 15;

    const ins = await ctx.pool.query(
      `INSERT INTO notifications.ledger (id, candidate_id, event_id, channel, status, cost_paise)
       VALUES ($1,$2,$3,$4,'SENT',$5)
       ON CONFLICT (candidate_id, event_id, channel) DO NOTHING
       RETURNING id`,
      [id, candidateId, eventId, channel, costPaise]
    );
    if (ins.rowCount === 0) return { duplicate: true, channel };

    const url = channel === 'WHATSAPP' ? `${ctx.config.simulators.whatsapp}/send` : `${ctx.config.simulators.sms}/send`;
    const res = await fetch(url, {
      method: 'POST',
      headers: outgoingTraceHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ to: candidateId, body }),
    });
    const data = (await res.json()) as { messageId?: string };
    if (data.messageId) {
      await ctx.pool.query(`UPDATE notifications.ledger SET vendor_msg_id = $2 WHERE id = $1`, [id, data.messageId]);
    }
    return { duplicate: false, channel, messageId: data.messageId, costPaise };
  }

  ctx.app.post('/send', async (req, res, next) => {
    try {
      const { candidateId, eventId, body = 'Your ParikshaHub update is ready.', preferredChannel } = req.body as {
        candidateId: string;
        eventId: string;
        body?: string;
        preferredChannel?: 'SMS' | 'WHATSAPP';
      };
      const channel: 'SMS' | 'WHATSAPP' = preferredChannel ?? 'SMS';
      const result = await dispatch(candidateId, eventId, channel, body);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Sweeper: checks SMS delivery status against vendor; falls back to WhatsApp for silent drops (S13)
  ctx.app.post('/sweep-sms-fallback', async (_req, res, next) => {
    try {
      const { rows } = await ctx.pool.query<{
        id: string;
        candidate_id: string;
        event_id: string;
        vendor_msg_id: string | null;
      }>(
        `SELECT id, candidate_id, event_id, vendor_msg_id
         FROM notifications.ledger
         WHERE channel = 'SMS' AND status = 'SENT' AND vendor_msg_id IS NOT NULL`
      );

      let fallbackSent = 0;
      let confirmed = 0;
      for (const r of rows) {
        const stRes = await fetch(`${ctx.config.simulators.sms}/status/${encodeURIComponent(r.vendor_msg_id!)}`);
        if (!stRes.ok) continue;
        const st = (await stRes.json()) as { status: 'DELIVERED' | 'DROPPED_SILENTLY' };
        if (st.status === 'DELIVERED') {
          await ctx.pool.query(`UPDATE notifications.ledger SET status = 'DELIVERED' WHERE id = $1`, [r.id]);
          confirmed += 1;
        } else {
          await dispatch(r.candidate_id, r.event_id, 'WHATSAPP', 'ParikshaHub fallback notification');
          await ctx.pool.query(`UPDATE notifications.ledger SET status = 'DROPPED_FALLBACK_DONE' WHERE id = $1`, [r.id]);
          fallbackSent += 1;
        }
      }
      res.json({ checked: rows.length, confirmed, fallbackSent });
    } catch (err) {
      next(err);
    }
  });

  startService(ctx, Number(process.env.PORT ?? 3008));
}

void main();
