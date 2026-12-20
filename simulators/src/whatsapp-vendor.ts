import crypto from 'node:crypto';
import express from 'express';
import { createLogger, tracingMiddleware } from '@parikshahub/shared';

/**
 * WhatsApp Vendor Simulator (port 4003)
 * - Reliable delivery (0% silent drops by default)
 * - Delayed delivery receipts (configurable receiptDelayMs)
 * - Higher cost per message (₹0.80 = 80 paise vs SMS ₹0.15 = 15 paise)
 */
const logger = createLogger('sim-whatsapp');
const app = express();
app.use(express.json());
app.use(tracingMiddleware('sim-whatsapp', logger));

const faults = {
  receiptDelayMs: 500,
  down: false,
};

const messages = new Map<string, { id: string; to: string; body: string; status: 'PENDING' | 'DELIVERED'; sentAt: string; deliverAtMs: number }>();

app.get('/health', (_req, res) => {
  res.json({ ok: !faults.down, service: 'sim-whatsapp', sent: messages.size, faults });
});

app.post('/_faults', (req, res) => {
  Object.assign(faults, req.body);
  res.json({ ok: true, faults });
});

app.post('/_reset', (_req, res) => {
  messages.clear();
  faults.receiptDelayMs = 500;
  faults.down = false;
  res.json({ ok: true });
});

app.post('/send', (req, res) => {
  if (faults.down) {
    res.status(503).json({ error: 'WhatsApp vendor down' });
    return;
  }
  const { to, body } = req.body as { to: string; body: string };
  if (!to || !body) {
    res.status(400).json({ error: 'to and body required' });
    return;
  }
  const id = `wa_${crypto.randomUUID().slice(0, 12)}`;
  const nowMs = Date.now();
  messages.set(id, {
    id,
    to,
    body,
    status: 'PENDING',
    sentAt: new Date(nowMs).toISOString(),
    deliverAtMs: nowMs + faults.receiptDelayMs,
  });
  res.status(200).json({ messageId: id, accepted: true, costPaise: 80 });
});

app.get('/status/:id', (req, res) => {
  const msg = messages.get(req.params.id);
  if (!msg) {
    res.status(404).json({ error: 'Message not found' });
    return;
  }
  const status = Date.now() >= msg.deliverAtMs ? 'DELIVERED' : 'PENDING';
  res.json({ ...msg, status });
});

const port = Number(process.env.PORT ?? 4003);
app.listen(port, () => logger.info('sim_whatsapp_started', { port }));
