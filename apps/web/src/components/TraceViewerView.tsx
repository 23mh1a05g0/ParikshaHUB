import React, { useMemo, useState } from 'react';
import type { AuthUser, NavTab, TraceEvent, TraceLookupResponse } from '../types';
import { AlertIcon, CopyIcon, LockIcon, TimelineIcon, UserKeyIcon } from './Icons';

interface TraceViewerViewProps {
  token: string;
  user: AuthUser | null;
  onNavigate: (tab: NavTab) => void;
  onNotify: (msg: string) => void;
}

const ALLOWED_ROLES = ['admin', 'controller', 'helpdesk'];

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function TraceViewerView({ token, user, onNavigate, onNotify }: TraceViewerViewProps) {
  const [traceId, setTraceId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trace, setTrace] = useState<TraceLookupResponse | null>(null);
  const [filterText, setFilterText] = useState('');
  const [producerFilter, setProducerFilter] = useState('ALL');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showRaw, setShowRaw] = useState(false);

  const canViewTraces = Boolean(token && user && ALLOWED_ROLES.includes(user.role));

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = traceId.trim();
    if (!trimmed) {
      setError('Enter a traceId or correlationId to search.');
      return;
    }
    setLoading(true);
    setError(null);
    setTrace(null);
    setExpanded({});
    try {
      const res = await fetch(`/api/traces/${encodeURIComponent(trimmed)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        setError(`HTTP ${res.status}: ${data.error ?? 'Unable to load trace'}`);
        return;
      }
      const typed = data as TraceLookupResponse;
      setTrace(typed);
      if (typed.events.length > 0 && typed.events[0]) {
        setExpanded({ [typed.events[0].event_id]: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setLoading(false);
    }
  }

  const producers = useMemo(() => {
    if (!trace) return [];
    return Array.from(new Set(trace.events.map((e) => e.producer))).sort();
  }, [trace]);

  const filteredEvents: TraceEvent[] = useMemo(() => {
    if (!trace) return [];
    const q = filterText.trim().toLowerCase();
    return trace.events.filter((ev) => {
      if (producerFilter !== 'ALL' && ev.producer !== producerFilter) return false;
      if (!q) return true;
      return (
        ev.event_type.toLowerCase().includes(q) ||
        ev.producer.toLowerCase().includes(q) ||
        ev.event_id.toLowerCase().includes(q) ||
        JSON.stringify(ev.payload).toLowerCase().includes(q)
      );
    });
  }, [trace, filterText, producerFilter]);

  function toggleOne(eventId: string) {
    setExpanded((prev) => ({ ...prev, [eventId]: !prev[eventId] }));
  }

  function setAllExpanded(open: boolean) {
    if (!trace) return;
    const next: Record<string, boolean> = {};
    for (const ev of trace.events) next[ev.event_id] = open;
    setExpanded(next);
  }

  return (
    <>
      <header className="page-header">
        <div>
          <div className="eyebrow">Observability &amp; Event Audit</div>
          <h1 className="page-title">End-to-End Trace Viewer</h1>
          <p className="page-subtitle">
            Reconstruct every step of an exam workflow from the immutable PostgreSQL{' '}
            <code>event_bus.event_log</code> table using a <code>traceId</code> or{' '}
            <code>correlationId</code>.
          </p>
        </div>
        <span className={canViewTraces ? 'badge badge-ok' : 'badge badge-warn'}>
          {canViewTraces ? `Authorized (${user?.role})` : 'Admin / Controller / Helpdesk'}
        </span>
      </header>

      {!canViewTraces ? (
        <div className="callout callout-navy">
          <LockIcon size={18} />
          <div style={{ flex: 1 }}>
            <strong>Privileged Role Required:</strong>{' '}
            {token
              ? `Your current role (${user?.role}) cannot query system traces. Sign in as admin, controller, or helpdesk.`
              : 'Sign in with an admin, controller, or helpdesk account to inspect cross-service event traces.'}
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('auth')}>
            <UserKeyIcon size={14} />
            Switch Role
          </button>
        </div>
      ) : (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Query Event Log</h2>
              <p className="card-subtitle">
                Calls <code>GET /api/traces/:traceId</code> ordered ascending by ledger sequence.
              </p>
            </div>
          </div>
          <div className="card-body">
            <form onSubmit={handleLookup} className="form-row">
              <div className="field">
                <label htmlFor="trace-id-input">Trace ID or Correlation ID</label>
                <input
                  id="trace-id-input"
                  className="input mono"
                  value={traceId}
                  onChange={(e) => setTraceId(e.target.value)}
                  placeholder="Paste traceId or correlationId…"
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  <TimelineIcon size={16} />
                  {loading ? 'Searching…' : 'Lookup Trace'}
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {error && (
        <div className="callout callout-err" role="alert">
          <AlertIcon size={16} />
          <span>{error}</span>
        </div>
      )}

      {trace && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                Trace Timeline{' '}
                <span className="badge badge-navy" style={{ marginLeft: 6, verticalAlign: 'middle' }}>
                  {trace.count} {trace.count === 1 ? 'event' : 'events'}
                </span>
              </h2>
              <p className="card-subtitle mono">{trace.traceId}</p>
            </div>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setAllExpanded(true)}
              >
                Expand All
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setAllExpanded(false)}
              >
                Collapse All
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setShowRaw((v) => !v)}
              >
                {showRaw ? 'Timeline View' : 'Raw JSON'}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(JSON.stringify(trace, null, 2));
                  onNotify('Full trace JSON copied');
                }}
              >
                <CopyIcon size={14} />
                Copy Trace
              </button>
            </div>
          </div>

          <div className="card-body form-stack">
            {trace.count === 0 ? (
              <div className="empty-state">
                <h3 className="empty-state-title">No matching events found</h3>
                <p className="empty-state-desc">
                  No records in <code>event_bus.event_log</code> matched this trace or correlation
                  ID. Trigger a workflow (e.g. payment, allocation, or scenario runner) and retry.
                </p>
              </div>
            ) : showRaw ? (
              <pre className="json-pre">{JSON.stringify(trace, null, 2)}</pre>
            ) : (
              <>
                <div className="form-row">
                  <div className="field">
                    <label htmlFor="trace-filter">Filter events</label>
                    <input
                      id="trace-filter"
                      className="input"
                      value={filterText}
                      onChange={(e) => setFilterText(e.target.value)}
                      placeholder="Filter by event type, producer, or payload text…"
                    />
                  </div>
                  <div className="field" style={{ maxWidth: 220 }}>
                    <label htmlFor="producer-filter">Producer service</label>
                    <select
                      id="producer-filter"
                      className="select"
                      value={producerFilter}
                      onChange={(e) => setProducerFilter(e.target.value)}
                    >
                      <option value="ALL">All Producers ({producers.length})</option>
                      {producers.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="timeline">
                  {filteredEvents.map((ev, idx) => {
                    const isOpen = Boolean(expanded[ev.event_id]);
                    return (
                      <div key={ev.event_id} className="timeline-item">
                        <div className="timeline-node">{idx + 1}</div>
                        <div className="timeline-card">
                          <div className={`timeline-head ${isOpen ? 'open' : ''}`}>
                            <div className="row-gap">
                              <span className="timeline-event-name">{ev.event_type}</span>
                              <span className="badge badge-gold">{ev.producer}</span>
                              <span className="badge">v{ev.schema_version}</span>
                              <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-400)' }}>
                                seq #{ev.seq}
                              </span>
                            </div>
                            <div className="row-gap">
                              <span style={{ fontSize: 12, color: 'var(--ink-500)' }}>
                                {formatTimestamp(ev.occurred_at)}
                              </span>
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                onClick={() => toggleOne(ev.event_id)}
                              >
                                {isOpen ? 'Hide' : 'Details'}
                              </button>
                            </div>
                          </div>
                          {isOpen && (
                            <div className="timeline-body">
                              <div className="trace-id-grid">
                                <span>
                                  <strong>Event ID:</strong>{' '}
                                  <code className="mono">{ev.event_id}</code>
                                </span>
                                <span>
                                  <strong>Correlation:</strong>{' '}
                                  <code className="mono">{ev.correlation_id}</code>
                                </span>
                                {ev.causation_id && (
                                  <span>
                                    <strong>Causation:</strong>{' '}
                                    <code className="mono">{ev.causation_id}</code>
                                  </span>
                                )}
                              </div>
                              <pre className="json-pre">{JSON.stringify(ev.payload, null, 2)}</pre>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}
