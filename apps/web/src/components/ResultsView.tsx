import React, { useEffect, useState } from 'react';
import type { AuthUser, CandidateResultResponse, NavTab } from '../types';
import { AlertIcon, AwardIcon, CopyIcon, LockIcon, PrinterIcon, UserKeyIcon } from './Icons';

interface ResultsViewProps {
  token: string;
  user: AuthUser | null;
  onNavigate: (tab: NavTab) => void;
  onNotify: (msg: string) => void;
}

export function ResultsView({ token, user, onNavigate, onNotify }: ResultsViewProps) {
  const defaultId = user?.role === 'candidate' ? user.id : 'cand-1';
  const [candidateId, setCandidateId] = useState(defaultId);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<CandidateResultResponse | null>(null);
  const [error, setError] = useState<{ status: number; code: string; message?: string } | null>(null);
  const [rawJson, setRawJson] = useState<string>('');
  const [showRaw, setShowRaw] = useState(false);
  const [cacheHeader, setCacheHeader] = useState<string | null>(null);

  useEffect(() => {
    if (user?.role === 'candidate') {
      setCandidateId(user.id);
    }
  }, [user]);

  async function lookup(targetId: string) {
    const trimmed = targetId.trim();
    if (!trimmed) {
      setError({ status: 400, code: 'VALIDATION_ERROR', message: 'Please enter a candidate ID.' });
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    setCacheHeader(null);
    try {
      const res = await fetch(`/api/results/${encodeURIComponent(trimmed)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      setCacheHeader(res.headers.get('x-cache'));
      const data = await res.json();
      setRawJson(JSON.stringify(data, null, 2));
      if (!res.ok) {
        setError({
          status: res.status,
          code: data.error ?? `HTTP_${res.status}`,
          message:
            res.status === 403
              ? 'Access denied by ownership guard (Invariant 10). Candidates may only view their own published result.'
              : res.status === 404 && data.error === 'NOT_PUBLISHED_YET'
                ? 'No result revision has been atomically published yet. Stage and publish a revision in the results service first.'
                : data.message,
        });
      } else {
        setResult(data as CandidateResultResponse);
      }
    } catch (err) {
      setError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Unable to fetch result.',
      });
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void lookup(candidateId);
  }

  const isPrivileged = user && ['admin', 'controller', 'helpdesk'].includes(user.role);

  return (
    <>
      <header className="page-header no-print">
        <div>
          <div className="eyebrow">Decoupled Read Model · Invariant 6 &amp; 10</div>
          <h1 className="page-title">Candidate Result Lookup</h1>
          <p className="page-subtitle">
            Served strictly from the isolated results read model and Redis cache — lookups remain
            live even when the scoring service is offline.
          </p>
        </div>
        {user ? (
          <span className="badge badge-navy">
            {isPrivileged ? 'Staff Access: All Candidates' : `Scoped: ${user.id}`}
          </span>
        ) : (
          <span className="badge badge-warn">
            <LockIcon size={12} />
            Sign In Required
          </span>
        )}
      </header>

      {!token ? (
        <div className="callout callout-navy no-print">
          <LockIcon size={18} />
          <div style={{ flex: 1 }}>
            <strong>Authentication required:</strong> Sign in as a candidate (to check personal
            results) or as <code>admin</code>, <code>controller</code>, or <code>helpdesk</code> to
            inspect any candidate scorecard.
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('auth')}>
            <UserKeyIcon size={14} />
            Sign In
          </button>
        </div>
      ) : (
        <section className="card no-print">
          <div className="card-header">
            <div>
              <h2 className="card-title">Lookup Published Scorecard</h2>
              <p className="card-subtitle">
                Calls <code>GET /api/results/:candidateId</code> with your Bearer JWT.
              </p>
            </div>
            <div className="row-gap">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setCandidateId('cand-1');
                  void lookup('cand-1');
                }}
              >
                Try cand-1
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => {
                  setCandidateId('cand-2');
                  void lookup('cand-2');
                }}
              >
                Try cand-2
              </button>
            </div>
          </div>
          <div className="card-body form-stack">
            <form onSubmit={handleSubmit} className="form-row">
              <div className="field">
                <label htmlFor="candidate-id-input">Candidate ID</label>
                <input
                  id="candidate-id-input"
                  className="input mono"
                  value={candidateId}
                  onChange={(e) => setCandidateId(e.target.value)}
                  placeholder="e.g. cand-1"
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  <AwardIcon size={16} />
                  {loading ? 'Fetching…' : 'Lookup Result'}
                </button>
              </div>
            </form>
            {user?.role === 'candidate' && (
              <span className="helper-text">
                Tip: Signed in as <strong>{user.id}</strong>. Try querying the other candidate ID to
                verify live HTTP 403 ownership enforcement.
              </span>
            )}
          </div>
        </section>
      )}

      {error && (
        <div
          className={`callout ${error.status === 403 ? 'callout-err' : error.status === 404 ? 'callout-warn' : 'callout-err'} no-print`}
          role="alert"
        >
          <AlertIcon size={18} />
          <div>
            <strong>
              HTTP {error.status || 'ERR'} — {error.code}
            </strong>
            {error.message && <div style={{ marginTop: 2 }}>{error.message}</div>}
          </div>
        </div>
      )}

      {result && (
        <section className="marksheet" aria-label="Official result scorecard">
          <div className="marksheet-top">
            <div>
              <div className="marksheet-board">Saptagiri State Recruitment Board</div>
              <div className="marksheet-sub">
                Official Published Statement of Marks · Revision #{result.revision_no}
              </div>
            </div>
            <div className="row-gap no-print">
              {cacheHeader && (
                <span className="badge badge-gold">Cache: {cacheHeader}</span>
              )}
              <button
                type="button"
                className="btn btn-ghost-light btn-sm"
                onClick={() => window.print()}
              >
                <PrinterIcon size={14} />
                Print
              </button>
            </div>
          </div>
          <div className="marksheet-body">
            <div className="row-between">
              <div>
                <div className="meta-label">Candidate Identifier</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 700, color: 'var(--navy-900)' }}>
                  {result.candidate_id}
                </div>
              </div>
              <span className="badge badge-ok">PUBLISHED · REV {result.revision_no}</span>
            </div>

            <div className="score-hero-grid">
              <div className="score-cell highlight">
                <div className="score-cell-label">Overall Rank</div>
                <div className="score-cell-value">#{result.rank}</div>
              </div>
              <div className="score-cell highlight">
                <div className="score-cell-label">Normalised Marks</div>
                <div className="score-cell-value">{result.normalised_marks}</div>
              </div>
              <div className="score-cell">
                <div className="score-cell-label">Raw Marks</div>
                <div className="score-cell-value">{result.raw_marks}</div>
              </div>
              <div className="score-cell">
                <div className="score-cell-label">Previous Marks</div>
                <div className="score-cell-value">{result.old_marks ?? '—'}</div>
              </div>
            </div>

            {(result.revision_reason || result.change_reason) && (
              <div className="callout callout-navy">
                <div>
                  {result.revision_reason && (
                    <div>
                      <strong>Publication Revision Reason:</strong> {result.revision_reason}
                    </div>
                  )}
                  {result.change_reason && (
                    <div style={{ marginTop: 4 }}>
                      <strong>Candidate Score Adjustment:</strong> {result.change_reason}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="row-between no-print">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => setShowRaw((v) => !v)}
              >
                {showRaw ? 'Hide Raw JSON' : 'Inspect Raw JSON'}
              </button>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(rawJson);
                  onNotify('Result JSON copied');
                }}
              >
                <CopyIcon size={14} />
                Copy JSON
              </button>
            </div>
            {showRaw && <pre className="json-pre no-print">{rawJson}</pre>}
          </div>
        </section>
      )}

      {token && !result && !error && (
        <div className="empty-state no-print">
          <h3 className="empty-state-title">No scorecard loaded</h3>
          <p className="empty-state-desc">
            Enter a candidate identifier above to query the active published revision from the
            results read model.
          </p>
        </div>
      )}
    </>
  );
}
