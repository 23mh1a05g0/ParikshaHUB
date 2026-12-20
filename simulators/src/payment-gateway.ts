import crypto from 'node:crypto';
import express from 'express';
import { createLogger, tracingMiddleware } from '@parikshahub/shared';

/**
 * Payment Gateway Simulator (port 4001)
 * Fault injection switches via POST /_faults:
 * - timeoutOnCharge: simulates HTTP delay/timeout on charge (gateway still records charge internally)
 * - duplicateCallbackCount: sends the webhook callback N times
 * - lateCallbackMs: delays a duplicate callback to simulate hour-late arrival
 * - callbackDisagreeStatus: webhook reports a different status than GET /status/:id (truth!)
 */
const logger = createLogger('sim-payment');
const app = express();
app.use(express.json());
app.use(tracingMiddleware('sim-payment', logger));

interface GatewayTx {
  txId: string;
  idempotencyKey: string;
  amountPaise: number;
  status: 'SUCCEEDED' | 'FAILED' | 'PENDING';
  callbackUrl?: string;
  createdAt: string;
}

const byIdempotencyKey = new Map<string, GatewayTx>();
const byTxId = new Map<string, GatewayTx>();

const faults = {
  timeoutOnCharge: false,
  timeoutMs: 2500,
  duplicateCallbackCount: 1,
  lateCallbackMs: 0,
  callbackDisagreeStatus: null as null | 'FAILED' | 'SUCCEEDED',
};

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'sim-payment', txCount: byTxId.size, faults });
});

app.post('/_faults', (req, res) => {
  Object.assign(faults, req.body);
  logger.info('faults_updated', { faults });
  res.json({ ok: true, faults });
});

app.post('/_reset', (_req, res) => {
  byIdempotencyKey.clear();
  byTxId.clear();
  faults.timeoutOnCharge = false;
  faults.duplicateCallbackCount = 1;
  faults.lateCallbackMs = 0;
  faults.callbackDisagreeStatus = null;
  res.json({ ok: true });
});

async function sendCallback(tx: GatewayTx, attemptLabel: string): Promise<void> {
  if (!tx.callbackUrl) return;
  const reportedStatus = faults.callbackDisagreeStatus ?? tx.status;
  try {
    await fetch(tx.callbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        txId: tx.txId,
        idempotencyKey: tx.idempotencyKey,
        amountPaise: tx.amountPaise,
        status: reportedStatus,
        attemptLabel,
        sentAt: new Date().toISOString(),
      }),
    });
  } catch (err) {
    logger.warn('callback_delivery_failed', { txId: tx.txId, error: String(err) });
  }
}

app.post('/charge', async (req, res) => {
  const { idempotencyKey, amountPaise, callbackUrl, forceStatus } = req.body as {
    idempotencyKey: string;
    amountPaise: number;
    callbackUrl?: string;
    forceStatus?: 'SUCCEEDED' | 'FAILED';
  };

  if (!idempotencyKey || !Number.isInteger(amountPaise)) {
    res.status(400).json({ error: 'idempotencyKey and integer amountPaise required' });
    return;
  }

  let tx = byIdempotencyKey.get(idempotencyKey);
  if (!tx) {
    tx = {
      txId: `gw_${crypto.randomUUID().slice(0, 12)}`,
      idempotencyKey,
      amountPaise,
      status: forceStatus ?? 'SUCCEEDED',
      callbackUrl,
      createdAt: new Date().toISOString(),
    };
    byIdempotencyKey.set(idempotencyKey, tx);
    byTxId.set(tx.txId, tx);

    // Fire configured callbacks asynchronously (supports duplicates & late arrival)
    const count = Math.max(0, faults.duplicateCallbackCount);
    for (let i = 0; i < count; i++) {
      const delay = i === count - 1 && faults.lateCallbackMs > 0 ? faults.lateCallbackMs : i * 50;
      setTimeout(() => {
        void sendCallback(tx!, `cb_${i + 1}`);
      }, delay);
    }
  }

  if (faults.timeoutOnCharge) {
    await new Promise((r) => setTimeout(r, faults.timeoutMs));
    res.status(504).json({ error: 'Gateway timeout (charge may have succeeded — query /status)' });
    return;
  }

  res.status(200).json({ txId: tx.txId, idempotencyKey: tx.idempotencyKey, status: tx.status });
});

app.get('/status/:idempotencyOrTxId', (req, res) => {
  const key = req.params.idempotencyOrTxId;
  const tx = byTxId.get(key) ?? byIdempotencyKey.get(key);
  if (!tx) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }
  // Authoritative truth (never poisoned by callbackDisagreeStatus)
  res.json(tx);
});

const port = Number(process.env.PORT ?? 4001);
app.listen(port, () => logger.info('sim_payment_started', { port }));
