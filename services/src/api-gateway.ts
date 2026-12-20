import {
  assertCandidateAccess,
  requireAuth,
  requireRole,
} from '@parikshahub/shared';
import { createService, startService } from './bootstrap.js';

/**
 * API Gateway / BFF (port 3000)
 * - Central auth/RBAC entry point
 * - Exposes end-to-end Trace Viewer endpoint (/api/traces/:traceId) reading event_bus.event_log
 * - Enforces candidate ownership checks (Invariant 10) on result lookups
 */
async function main() {
  const ctx = await createService('api-gateway');
  const auth = requireAuth(ctx.config.jwtSecret, () => Math.floor(ctx.clock.nowMs() / 1000));

  // Public auth passthrough
  ctx.app.post('/api/auth/login', async (req, res, next) => {
    try {
      const r = await fetch(`${ctx.config.services.identity}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(req.body),
      });
      res.status(r.status).json(await r.json());
    } catch (err) {
      next(err);
    }
  });

  // Public QR verify passthrough (no auth, no PII)
  ctx.app.get('/api/admitcard/verify', async (req, res, next) => {
    try {
      const token = String(req.query.token ?? '');
      const r = await fetch(`${ctx.config.services.admitcard}/verify?token=${encodeURIComponent(token)}`);
      res.status(r.status).json(await r.json());
    } catch (err) {
      next(err);
    }
  });

  // Ownership-protected result lookup (Invariant 10 + Scenario 12)
  ctx.app.get('/api/results/:candidateId', auth, async (req, res, next) => {
    try {
      const candidateId = String(req.params.candidateId);
      assertCandidateAccess(req.user, candidateId, ['admin', 'controller', 'helpdesk']);
      const r = await fetch(`${ctx.config.services.results}/lookup/${encodeURIComponent(candidateId)}`);
      res.status(r.status).json(await r.json());
    } catch (err) {
      next(err);
    }
  });

  // End-to-end Trace Viewer query endpoint (reads event_bus.event_log)
  ctx.app.get('/api/traces/:traceId', auth, requireRole('admin', 'controller', 'helpdesk'), async (req, res, next) => {
    try {
      const { rows } = await ctx.pool.query(
        `SELECT seq, event_id, event_type, schema_version, producer, occurred_at, trace_id, correlation_id, causation_id, payload
         FROM event_bus.event_log
         WHERE trace_id = $1 OR correlation_id = $1
         ORDER BY seq ASC`,
        [req.params.traceId]
      );
      res.json({ traceId: req.params.traceId, count: rows.length, events: rows });
    } catch (err) {
      next(err);
    }
  });

  // Aggregated system status endpoint for UI dashboard
  ctx.app.get('/api/status', async (_req, res) => {
    const entries = Object.entries(ctx.config.services).filter(([k]) => k !== 'apiGateway');
    const checks = await Promise.all(
      entries.map(async ([name, url]) => {
        try {
          const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) });
          return [name, r.ok ? 'UP' : 'DEGRADED'] as const;
        } catch {
          return [name, 'DOWN'] as const;
        }
      })
    );
    res.json({ gateway: 'UP', services: Object.fromEntries(checks) });
  });

  startService(ctx, Number(process.env.PORT ?? 3000));
}

void main();
