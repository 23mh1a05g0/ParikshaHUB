import React, { useState } from 'react';
import type { QrCheckHistoryItem, QrVerifyResponse } from '../types';
import { AlertIcon, CheckIcon, CopyIcon, LockIcon, QrIcon, ShieldCheckIcon } from './Icons';

interface VerifyQrViewProps {
  onNotify: (msg: string) => void;
}

function getVerdictMeta(result: QrVerifyResponse) {
  if (result.valid && result.status === 'VALID') {
    return {
      cls: 'valid',
      badge: 'badge badge-ok',
      title: 'Authentic & Valid Admit Card',
      summary: 'Signature verified against the recruitment board QR key and card is currently active.',
    };
  }
  if (result.status === 'REPLACED' || result.status === 'WITHDRAWN') {
    return {
      cls: 'replaced',
      badge: 'badge badge-warn',
      title: `Card ${result.status} — Do Not Accept`,
      summary:
        'A newer admit card has superseded this token or the card was withdrawn (Invariant 8). Ask the candidate for their latest issued PDF.',
    };
  }
  return {
    cls: 'invalid',
    badge: 'badge badge-err',
    title: result.status === 'NOT_FOUND' ? 'Admit Card Not Found' : 'Invalid QR Signature',
    summary:
      result.status === 'NOT_FOUND'
        ? 'The signature format parsed, but no matching record exists in the admit card registry.'
        : 'The token signature could not be verified. It may be truncated, altered, or forged.',
  };
}

export function VerifyQrView({ onNotify }: VerifyQrViewProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<QrVerifyResponse | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [history, setHistory] = useState<QrCheckHistoryItem[]>([]);

  async function runVerify(rawToken: string) {
    const trimmed = rawToken.trim();
    if (!trimmed) {
      setError('Enter a signed QR token to verify.');
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/admitcard/verify?token=${encodeURIComponent(trimmed)}`);
      const data = (await res.json()) as QrVerifyResponse;
      setResult(data);
      const preview =
        trimmed.length > 26 ? `${trimmed.slice(0, 14)}…${trimmed.slice(-10)}` : trimmed;
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          tokenPreview: preview,
          fullToken: trimmed,
          checkedAt: new Date().toLocaleTimeString(),
          result: data,
        },
        ...prev.slice(0, 7),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Verification request failed');
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void runVerify(tokenInput);
  }

  async function copyRaw() {
    if (!result) return;
    await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
    onNotify('Verification JSON copied');
  }

  const verdict = result ? getVerdictMeta(result) : null;

  return (
    <>
      <header className="page-header">
        <div>
          <div className="eyebrow">Public Verification Desk</div>
          <h1 className="page-title">Admit Card QR Verification</h1>
          <p className="page-subtitle">
            Verify any HMAC-signed ParikshaHub QR token at exam centres. No login required and no
            personally identifiable information (PII) is returned.
          </p>
        </div>
        <span className="badge badge-ok">
          <LockIcon size={12} />
          Zero-PII Endpoint
        </span>
      </header>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Verify Signed Token</h2>
            <p className="card-subtitle">
              Calls <code>GET /api/admitcard/verify?token=…</code> against the admit card registry.
            </p>
          </div>
        </div>
        <div className="card-body form-stack">
          <form onSubmit={handleSubmit} className="form-stack">
            <div className="field">
              <label htmlFor="qr-token-input">Signed Admit Card QR Token</label>
              <div className="form-row">
                <input
                  id="qr-token-input"
                  className="input mono"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste HMAC-signed QR token (e.g. eyJjYXJkSWQiOi…)"
                  style={{ flex: 1 }}
                />
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  <QrIcon size={16} />
                  {loading ? 'Verifying…' : 'Verify Token'}
                </button>
                {tokenInput && (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      setTokenInput('');
                      setResult(null);
                      setError(null);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <span className="helper-text">
                Tip: Tokens issued via <code>POST /cards/bulk</code> or{' '}
                <code>POST /cards/:candidateId/reissue</code> can be pasted here to check live
                revocation status.
              </span>
            </div>
          </form>

          {error && (
            <div className="callout callout-err" role="alert">
              <AlertIcon size={16} />
              <span>{error}</span>
            </div>
          )}

          {result && verdict && (
            <div className={`verdict-box ${verdict.cls}`} role="status">
              <div className="verdict-header">
                <div className="row-gap">
                  {result.valid ? <ShieldCheckIcon size={24} /> : <AlertIcon size={22} />}
                  <div>
                    <h3 className="verdict-title">{verdict.title}</h3>
                    <div style={{ fontSize: 13, marginTop: 2 }}>{verdict.summary}</div>
                  </div>
                </div>
                <span className={verdict.badge}>{result.status}</span>
              </div>

              <div className="meta-grid">
                <div className="meta-item">
                  <div className="meta-label">Credential Status</div>
                  <div className="meta-val">{result.status}</div>
                </div>
                <div className="meta-item">
                  <div className="meta-label">Card Version</div>
                  <div className="meta-val">{result.version !== undefined ? `v${result.version}` : '—'}</div>
                </div>
                <div className="meta-item">
                  <div className="meta-label">Assigned Centre</div>
                  <div className="meta-val mono">{result.centreId ?? '—'}</div>
                </div>
                <div className="meta-item">
                  <div className="meta-label">Exam Shift</div>
                  <div className="meta-val">{result.shift !== undefined ? `Shift ${result.shift}` : '—'}</div>
                </div>
              </div>

              <div className="row-between">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setShowRaw((v) => !v)}
                >
                  {showRaw ? 'Hide Raw Response' : 'Inspect Raw JSON'}
                </button>
                <button type="button" className="btn btn-outline btn-sm" onClick={() => void copyRaw()}>
                  <CopyIcon size={14} />
                  Copy JSON
                </button>
              </div>
              {showRaw && <pre className="json-pre">{JSON.stringify(result, null, 2)}</pre>}
            </div>
          )}

          {!result && !error && (
            <div className="empty-state">
              <h3 className="empty-state-title">Ready for verification</h3>
              <p className="empty-state-desc">
                Paste any signed admit card token above. Superseded cards are immediately flagged as{' '}
                <strong>REPLACED</strong> to enforce the single-valid-card invariant at every gate.
              </p>
            </div>
          )}
        </div>
      </section>

      {history.length > 0 && (
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Recent Checks (This Session)</h2>
              <p className="card-subtitle">Click Re-check to verify whether a token has been revoked since.</p>
            </div>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setHistory([])}>
              Clear History
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Token Preview</th>
                  <th>Status</th>
                  <th>Version</th>
                  <th>Centre</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="mono">{item.checkedAt}</td>
                    <td className="mono">{item.tokenPreview}</td>
                    <td>
                      <span
                        className={
                          item.result.valid
                            ? 'badge badge-ok'
                            : item.result.status === 'REPLACED' || item.result.status === 'WITHDRAWN'
                              ? 'badge badge-warn'
                              : 'badge badge-err'
                        }
                      >
                        {item.result.valid && <CheckIcon size={11} />}
                        {item.result.status}
                      </span>
                    </td>
                    <td>{item.result.version !== undefined ? `v${item.result.version}` : '—'}</td>
                    <td className="mono">{item.result.centreId ?? '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          setTokenInput(item.fullToken);
                          void runVerify(item.fullToken);
                        }}
                      >
                        Re-check
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
