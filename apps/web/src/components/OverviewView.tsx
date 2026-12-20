import React from 'react';
import {
  SERVICE_DIRECTORY,
  type AuthUser,
  type NavTab,
  type ServiceState,
  type SystemStatusResponse,
} from '../types';
import {
  AwardIcon,
  ChevronRightIcon,
  QrIcon,
  RefreshIcon,
  TimelineIcon,
} from './Icons';

interface OverviewViewProps {
  status: SystemStatusResponse | null;
  statusError: string | null;
  loadingStatus: boolean;
  latencyMs: number | null;
  lastChecked: string | null;
  autoRefresh: boolean;
  onToggleAutoRefresh: (next: boolean) => void;
  onRefreshStatus: () => void;
  user: AuthUser | null;
  onNavigate: (tab: NavTab) => void;
}

function badgeClassForState(state?: ServiceState): string {
  if (state === 'UP') return 'badge badge-ok';
  if (state === 'DEGRADED') return 'badge badge-warn';
  if (state === 'DOWN') return 'badge badge-err';
  return 'badge';
}

export function OverviewView({
  status,
  statusError,
  loadingStatus,
  latencyMs,
  lastChecked,
  autoRefresh,
  onToggleAutoRefresh,
  onRefreshStatus,
  user,
  onNavigate,
}: OverviewViewProps) {
  const totalServices = SERVICE_DIRECTORY.length;
  const upCount = status
    ? SERVICE_DIRECTORY.filter((s) => status.services[s.key] === 'UP').length
    : 0;
  const degradedCount = status
    ? SERVICE_DIRECTORY.filter((s) => status.services[s.key] === 'DEGRADED').length
    : 0;
  const downCount = status
    ? SERVICE_DIRECTORY.filter((s) => status.services[s.key] === 'DOWN').length
    : 0;

  const gatewayState = status?.gateway ?? (statusError ? 'DOWN' : undefined);

  return (
    <>
      <section className="hero-banner">
        <div className="hero-inner">
          <div>
            <div className="hero-eyebrow">Saptagiri State Recruitment Board</div>
            <h1 className="hero-title">Examination Control &amp; Verification Portal</h1>
            <p className="hero-desc">
              Unified operational console for resilient recruitment infrastructure — supporting
              ~9 lakh applicants across 450 centres and 30 districts with PostgreSQL-enforced
              invariants and immutable event auditing.
            </p>
          </div>
          <div className="hero-actions">
            <button type="button" className="btn btn-gold" onClick={() => onNavigate('verify')}>
              <QrIcon size={16} />
              Verify Admit Card
            </button>
            <button
              type="button"
              className="btn btn-ghost-light"
              onClick={() => onNavigate(user ? 'results' : 'auth')}
            >
              {user ? 'Open Candidate Results' : 'Sign In with Demo Role'}
            </button>
          </div>
        </div>
      </section>

      <section className="kpi-grid" aria-label="Platform telemetry summary">
        <div className={`kpi-card ${upCount === totalServices && status ? 'ok' : downCount > 0 ? 'err' : 'gold'}`}>
          <div className="kpi-label">Services Online</div>
          <div className="kpi-value">
            {status ? `${upCount} / ${totalServices}` : '—'}
          </div>
          <div className="kpi-meta">
            {status
              ? degradedCount > 0 || downCount > 0
                ? `${degradedCount} degraded · ${downCount} offline`
                : 'All domain services operational'
              : 'Awaiting live status check'}
          </div>
        </div>

        <div className={`kpi-card ${gatewayState === 'UP' ? 'ok' : gatewayState === 'DOWN' ? 'err' : ''}`}>
          <div className="kpi-label">API Gateway</div>
          <div className="kpi-value">{gatewayState ?? 'CHECKING'}</div>
          <div className="kpi-meta">
            {latencyMs !== null ? `Round-trip ${latencyMs} ms` : 'Endpoint /api/status'}
          </div>
        </div>

        <div className="kpi-card gold">
          <div className="kpi-label">Active Session</div>
          <div className="kpi-value" style={{ fontSize: 20 }}>
            {user ? user.role : 'Public'}
          </div>
          <div className="kpi-meta">
            {user ? user.name : 'Sign in for results & traces'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Last Health Poll</div>
          <div className="kpi-value" style={{ fontSize: 20 }}>
            {lastChecked ?? '—'}
          </div>
          <div className="kpi-meta">
            {autoRefresh ? 'Auto-refreshing every 15s' : 'Manual refresh mode'}
          </div>
        </div>
      </section>

      {statusError && (
        <div className="callout callout-err" role="alert">
          <div>
            <strong>Unable to reach API Gateway:</strong> {statusError}. Ensure the Docker Compose
            stack is running and proxying <code>/api/status</code>.
          </div>
        </div>
      )}

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Microservices Health Matrix</h2>
            <p className="card-subtitle">
              Live status reported by <code>GET /api/status</code> across all 9 bounded-context services.
            </p>
          </div>
          <div className="row-gap">
            <label className="toggle-label">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => onToggleAutoRefresh(e.target.checked)}
              />
              Auto-refresh (15s)
            </label>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={onRefreshStatus}
              disabled={loadingStatus}
            >
              <RefreshIcon size={14} className={loadingStatus ? 'spin' : undefined} />
              {loadingStatus ? 'Checking…' : 'Refresh Status'}
            </button>
          </div>
        </div>
        <div className="card-body">
          <div className="services-grid">
            {SERVICE_DIRECTORY.map((svc) => {
              const state = status?.services[svc.key];
              return (
                <article key={svc.key} className="service-tile">
                  <div className="service-tile-top">
                    <div>
                      <div className="service-name">{svc.label}</div>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--ink-400)', marginTop: 1 }}>
                        schema: {svc.schema} · :{svc.port}
                      </div>
                    </div>
                    <span className={badgeClassForState(state)}>
                      <span className="status-dot" />
                      {state ?? '—'}
                    </span>
                  </div>
                  <p className="service-desc">{svc.responsibility}</p>
                  <div className="service-meta-row">
                    <span>{svc.invariant}</span>
                    <span className="mono">{svc.key}</span>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section aria-label="Quick portals">
        <div className="quick-grid">
          <button type="button" className="quick-card" onClick={() => onNavigate('verify')}>
            <span className="quick-icon">
              <QrIcon size={18} />
            </span>
            <span className="quick-title">
              Public QR Verification
              <ChevronRightIcon size={16} />
            </span>
            <span className="quick-desc">
              Validate HMAC-signed admit card tokens with zero personal data exposure.
            </span>
          </button>

          <button type="button" className="quick-card" onClick={() => onNavigate('results')}>
            <span className="quick-icon">
              <AwardIcon size={18} />
            </span>
            <span className="quick-title">
              Candidate Result Lookup
              <ChevronRightIcon size={16} />
            </span>
            <span className="quick-desc">
              Access official published scorecards served from the decoupled read model.
            </span>
          </button>

          <button type="button" className="quick-card" onClick={() => onNavigate('traces')}>
            <span className="quick-icon">
              <TimelineIcon size={18} />
            </span>
            <span className="quick-title">
              End-to-End Trace Viewer
              <ChevronRightIcon size={16} />
            </span>
            <span className="quick-desc">
              Inspect causal event chains across <code>event_bus.event_log</code> by trace or correlation ID.
            </span>
          </button>
        </div>
      </section>
    </>
  );
}
