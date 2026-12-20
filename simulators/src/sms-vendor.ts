import crypto from 'node:crypto';
import express from 'express';
import { TokenBucketLimiter, createLogger, tracingMiddleware } from '@parikshahub/shared';

/**
 * SMS Vendor Simulator (port 4002)
 * - Enforces rate limit (default 100 msg/s via TokenBucketLimiter)
 * - Silently drops configurable fraction (default 2%) returning 200 OK accepted
 *   but marking internal status as DROPPED_SILENTLY when queried.
 */
const logger = createLogger('sim-sms');
const app = express();
app.use(express.json());
app.use(tracingMiddleware('sim-sms', logger));

const faults = {
  rateLimitPerSec: Number(process.env.SMS_RATE_LIMIT_PER_SEC ?? 100),
  silentDropRate: 0.02, // 2%
  down: false,
};

let bucket = new TokenBucketLimiter(faults.rateLimitPerSec, faults.rateLimitPerSec);
const messages = new Map<string, { id: string; to: string; body: string; status: 'DELIVERED' | 'DROPPED_SILENTLY'; sentAt: string }>();

app.get('/health', (_req, res) => {
  res.json({ ok: !faults.down, service: 'sim-sms', sent: messages.size, faults });
});

app.post('/_faults', (req, res) => {
  Object.assign(faults, req.body);
  if (typeof req.body.rateLimitPerSec === 'number') {
    bucket = new TokenBucketLimiter(faults.rateLimitPerSec, faults.rateLimitPerSec);
  }
  res.json({ ok: true, faults });
});

app.post('/_reset', (_req, res) => {
  messages.clear();
  faults.silentDropRate = 0.02;
  faults.down = false;
  res.json({ ok: true });
});

app.post('/send', (req, res) => {
  if (faults.down) {
    res.status(503).json({ error: 'SMS vendor down' });
    return;
  }
  if (!bucket.tryAcquire(1)) {
    res.status(429).json({ error: 'Rate limit exceeded', retryAfterMs: bucket.msUntilAvailable(1) });
    return;
  }
  const { to, body, deterministicSeed } = req.body as { to: string; body: string; deterministicSeed?: number };
  if (!to || !body) {
    res.status(400).json({ error: 'to and body required' });
    return;
  }

  const id = `sms_${crypto.randomUUID().slice(0, 12)}`;
  const roll =
    typeof deterministicSeed === 'number'
      ? Math.abs(Math.sin(deterministicSeed + messages.size) * 10000) % 1
      : Math.random();
  const dropped = roll < faults.silentDropRate;

  messages.set(id, {
    id,
    to,
    body,
    status: dropped ? 'DROPPED_SILENTLY' : 'DELIVERED',
    sentAt: new Date().toISOString(),
  });

  // Always returns 200 accepted even when silently dropped (matches brief!)
  res.status(200).json({ messageId: id, accepted: true, costPaise: 15 });
});

app.get('/status/:id', (req, res) => {
  const msg = messages.get(req.params.id);
  if (!msg) {
    res.status(404).json({ error: 'Message not found' });
    return;
  }
  res.json(msg);
});

const port = Number(process.env.PORT ?? 4002);
app.listen(port, () => logger.info('sim_sms_started', { port }));
