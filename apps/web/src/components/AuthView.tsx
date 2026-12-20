import React, { useState } from 'react';
import { DEMO_ACCOUNTS, type AuthUser, type DemoAccount } from '../types';
import { AlertIcon, CheckIcon, LogOutIcon, UserKeyIcon } from './Icons';

interface AuthViewProps {
  user: AuthUser | null;
  onLogin: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  onLogout: () => void;
}

export function AuthView({ user, onLogin, onLogout }: AuthViewProps) {
  const [email, setEmail] = useState('admin@pariksha.demo');
  const [password, setPassword] = useState('demo1234');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitCredentials(nextEmail: string, nextPassword: string) {
    setSubmitting(true);
    setError(null);
    const res = await onLogin(nextEmail, nextPassword);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error ?? 'Sign-in failed');
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void submitCredentials(email, password);
  }

  function handleQuickSelect(account: DemoAccount) {
    setEmail(account.email);
    setPassword('demo1234');
    void submitCredentials(account.email, 'demo1234');
  }

  return (
    <>
      <header className="page-header">
        <div>
          <div className="eyebrow">Identity &amp; Access Control · HS256 JWT</div>
          <h1 className="page-title">Portal Sign In &amp; Demo Roles</h1>
          <p className="page-subtitle">
            Authenticate against <code>POST /api/auth/login</code>. Select any seeded role below
            to explore RBAC permissions and candidate data isolation.
          </p>
        </div>
        {user && (
          <button type="button" className="btn btn-outline btn-sm" onClick={onLogout}>
            <LogOutIcon size={14} />
            Sign Out ({user.role})
          </button>
        )}
      </header>

      <div className="auth-grid">
        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Sign In</h2>
              <p className="card-subtitle">Demo password for all accounts: <code>demo1234</code></p>
            </div>
          </div>
          <div className="card-body form-stack">
            {user && (
              <div className="callout callout-ok">
                <CheckIcon size={16} />
                <div>
                  <strong>Active Session:</strong> {user.name} ({user.role})
                  <div className="mono" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {user.email} · id: {user.id}
                  </div>
                </div>
              </div>
            )}

            {error && (
              <div className="callout callout-err" role="alert">
                <AlertIcon size={16} />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="form-stack">
              <div className="field">
                <label htmlFor="login-email">Email Address</label>
                <input
                  id="login-email"
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@pariksha.demo"
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="login-password">Password</label>
                <input
                  id="login-password"
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                />
              </div>

              <button type="submit" className="btn btn-primary" disabled={submitting}>
                <UserKeyIcon size={16} />
                {submitting ? 'Signing In…' : user ? 'Switch Session' : 'Sign In'}
              </button>
            </form>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Seeded Demo Role Directory</h2>
              <p className="card-subtitle">
                One-click sign-in for all 9 accounts provisioned by the identity service.
              </p>
            </div>
            <span className="badge badge-gold">Password: demo1234</span>
          </div>
          <div className="card-body">
            <div className="role-grid">
              {DEMO_ACCOUNTS.map((acct) => {
                const isActive = user?.email === acct.email;
                return (
                  <article key={acct.id} className={`role-card ${isActive ? 'active' : ''}`}>
                    <div className="role-card-top">
                      <div>
                        <div className="role-name">{acct.name}</div>
                        <div className="role-email">{acct.email}</div>
                      </div>
                      <span className={isActive ? 'badge badge-ok' : 'badge badge-navy'}>
                        {isActive ? 'Active' : acct.role}
                      </span>
                    </div>
                    <p className="role-desc">{acct.description}</p>
                    <div className="row-between" style={{ marginTop: 4 }}>
                      <div className="perm-row">
                        {acct.permissions.map((p) => (
                          <span key={p} className="badge" style={{ fontSize: 9.5, padding: '1.5px 6px' }}>
                            {p}
                          </span>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={submitting || isActive}
                        onClick={() => handleQuickSelect(acct)}
                      >
                        {isActive ? 'Current' : 'Use Role'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
