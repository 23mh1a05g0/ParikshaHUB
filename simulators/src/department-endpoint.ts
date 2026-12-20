import express from 'express';
import { createLogger, tracingMiddleware, verifyDepartmentWebhook } from '@parikshahub/shared';

/**
 * Recruiting Department Endpoint Simulator (port 4005)
 * - Toggle down/up via POST /_faults { down: true/false }
 * - Verifies HMAC-SHA256 signatures on every incoming webhook
 * - Records every accepted event and sequence number for S14 verification
 */
const logger = createLogger('sim-department');
const app = express();
app.use(express.json({
  verify: (req, _res, buf) => {
    (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
  },
}));
app.use(tracingMiddleware('sim-department', logger));

const faults = {
  down: false,
  sharedSecret: process.env.DEPT_WEBHOOK_SECRET ?? 'dept-dev-secret-change-in-prod',
};

const received: Array<{ deptId: string; seq: number; timestamp: string; verified: boolean; body: unknown }> = [];

app.get('/health', (_req, res) => {
  res.json({ ok: !faults.down, service: 'sim-department', receivedCount: received.length, faults: { down: faults.down } });
});

app.post('/_faults', (req, res) => {
  Object.assign(faults, req.body);
  res.json({ ok: true, down: faults.down });
});

app.post('/_reset', (_req, res) => {
  received.length = 0;
  faults.down = false;
  res.json({ ok: true });
});

app.get('/received', (_req, res) => {
  res.json({ count: received.length, events: received });
});

app.post('/webhook/:deptId', (req, res) => {
  if (faults.down) {
    res.status(503).json({ error: 'Department endpoint temporarily unavailable' });
    return;
  }
  const timestamp = String(req.header('x-pariksha-timestamp') ?? '');
  const seq = Number(req.header('x-pariksha-seq') ?? '-1');
  const sig = String(req.header('x-pariksha-signature') ?? '');
  const rawBody = (req as express.Request & { rawBody?: string }).rawBody ?? JSON.stringify(req.body);

  const verified = verifyDepartmentWebhook(faults.sharedSecret, timestamp, seq, rawBody, sig);
  if (!verified) {
    res.status(401).json({ error: 'Invalid HMAC-SHA256 signature' });
    return;
  }

  received.push({ deptId: req.params.deptId, seq, timestamp, verified, body: req.body });
  res.status(200).json({ ok: true, seq });
});

const port = Number(process.env.PORT ?? 4005);
app.listen(port, () => logger.info('sim_dept_started', { port }));
