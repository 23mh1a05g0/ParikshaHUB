import React, { useCallback, useEffect, useState } from 'react';
import {
  SERVICE_DIRECTORY,
  type AuthUser,
  type NavTab,
  type SystemStatusResponse,
} from './types';
import {
  AwardIcon,
  BookIcon,
  CheckIcon,
  CrestEmblem,
  LogOutIcon,
  OverviewIcon,
  QrIcon,
  TimelineIcon,
  UserKeyIcon,
} from './components/Icons';
import { OverviewView } from './components/OverviewView';
import { VerifyQrView } from './components/VerifyQrView';
import { ResultsView } from './components/ResultsView';
import { TraceViewerView } from './components/TraceViewerView';
import { AuthView } from './components/AuthView';
import { ArchitectureView } from './components/ArchitectureView';

const SESSION_STORAGE_KEY = 'parikshahub.session.v1';

interface StoredSession {
  token: string;
  user: AuthUser;
}

function loadStoredSession(): StoredSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (parsed?.token && parsed?.user?.email) return parsed;
    return null;
  } catch {
    return null;
  }
}

export default function App() {
  const initialSession = loadStoredSession();
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [token, setToken] = useState(initialSession?.token ?? '');
  const [user, setUser] = useState<AuthUser | null>(initialSession?.user ?? null);

  const [status, setStatus] = useState<SystemStatusResponse | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(t);
  }, [toast]);

  const fetchStatus = useCallback(async () => {
    setLoadingStatus(true);
    const start = performance.now();
    try {
      const res = await fetch('/api/status');
      const elapsed = Math.round(performance.now() - start);
      if (!res.ok) {
        setStatusError(`Gateway responded with HTTP ${res.status}`);
        setLatencyMs(elapsed);
        return;
      }
      const data = (await res.json()) as SystemStatusResponse;
      setStatus(data);
      setStatusError(null);
      setLatencyMs(elapsed);
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Network error');
      setLatencyMs(null);
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!autoRefresh) return;
    const id = window.setInterval(() => {
      void fetchStatus();
    }, 15_000);
    return () => window.clearInterval(id);
  }, [autoRefresh, fetchStatus]);

  async function handleLogin(
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        return { ok: false, error: data.error ?? `HTTP ${res.status}` };
      }
      setToken(data.token);
      setUser(data.user);
      sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify({ token: data.token, user: data.user })
      );
      showToast(`Signed in as ${data.user.name} (${data.user.role})`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Login request failed' };
    }
  }

  function handleLogout() {
    setToken('');
    setUser(null);
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    showToast('Signed out');
  }

  const upCount = status
    ? SERVICE_DIRECTORY.filter((s) => status.services[s.key] === 'UP').length
    : 0;
  const totalServices = SERVICE_DIRECTORY.length;

  const gatewayPillClass =
    statusError || status?.gateway === 'DOWN'
      ? 'status-pill-btn down'
      : status && upCount === totalServices
        ? 'status-pill-btn up'
        : status
          ? 'status-pill-btn degraded'
          : 'status-pill-btn';

  const gatewayPillLabel = statusError
    ? 'Gateway Offline'
    : status
      ? `${upCount}/${totalServices} Services UP`
      : 'Checking status…';

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ReactNode;
    tag?: string;
  }> = [
    { id: 'overview', label: 'System Overview', icon: <OverviewIcon size={17} /> },
    { id: 'verify', label: 'Admit Card Verify', icon: <QrIcon size={17} />, tag: 'Public' },
    { id: 'results', label: 'Candidate Results', icon: <AwardIcon size={17} />, tag: 'Auth' },
    { id: 'traces', label: 'Event Trace Viewer', icon: <TimelineIcon size={17} />, tag: 'Staff' },
    { id: 'auth', label: 'Sign In & Roles', icon: <UserKeyIcon size={17} /> },
    { id: 'architecture', label: 'Architecture', icon: <BookIcon size={17} /> },
  ];

  return (
    <div className="app-shell">
      <div className="official-ribbon">
        <div className="ribbon-inner">
          <span className="ribbon-title">
            <span className="ribbon-dot" />
            Saptagiri State Recruitment Board · Public Examination Infrastructure
          </span>
          <span className="ribbon-meta">
            ~9 Lakh Applicants · 450 Centres · 30 Districts · 3 Shifts
          </span>
        </div>
      </div>

      <header className="site-header">
        <div className="header-inner">
          <button
            type="button"
            className="brand"
            onClick={() => setActiveTab('overview')}
            aria-label="Go to ParikshaHub overview"
          >
            <CrestEmblem size={40} />
            <div className="brand-text">
              <span className="brand-name">ParikshaHub</span>
              <span className="brand-sub">Exam Control, Verification &amp; Audit Console</span>
            </div>
          </button>

          <div className="header-actions">
            <button
              type="button"
              className={gatewayPillClass}
              onClick={() => void fetchStatus()}
              title="Click to refresh live service health"
            >
              <span className="status-dot" />
              {gatewayPillLabel}
            </button>

            {user ? (
              <div className="session-chip">
                <span className="session-name">{user.name}</span>
                <span className="session-role-badge">{user.role}</span>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={handleLogout}
                  title="Sign out"
                  aria-label="Sign out"
                >
                  <LogOutIcon size={15} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setActiveTab('auth')}
              >
                <UserKeyIcon size={14} />
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="workspace">
        <aside className="sidebar" aria-label="Portal navigation">
          <nav className="nav-card">
            <div className="nav-section-label">Console Modules</div>
            <div className="nav-list">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => setActiveTab(item.id)}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  {item.tag && <span className="nav-tag">{item.tag}</span>}
                </button>
              ))}
            </div>
          </nav>

          <div className="sidebar-note">
            <div className="sidebar-note-title">Database Integrity</div>
            Core exam invariants — payment idempotency, seat capacity, single valid admit card,
            and reasoned revisions — are enforced directly inside PostgreSQL constraints.
          </div>
        </aside>

        <main className="main-content">
          {activeTab === 'overview' && (
            <OverviewView
              status={status}
              statusError={statusError}
              loadingStatus={loadingStatus}
              latencyMs={latencyMs}
              lastChecked={lastChecked}
              autoRefresh={autoRefresh}
              onToggleAutoRefresh={setAutoRefresh}
              onRefreshStatus={() => void fetchStatus()}
              user={user}
              onNavigate={setActiveTab}
            />
          )}

          {activeTab === 'verify' && <VerifyQrView onNotify={showToast} />}

          {activeTab === 'results' && (
            <ResultsView
              token={token}
              user={user}
              onNavigate={setActiveTab}
              onNotify={showToast}
            />
          )}

          {activeTab === 'traces' && (
            <TraceViewerView
              token={token}
              user={user}
              onNavigate={setActiveTab}
              onNotify={showToast}
            />
          )}

          {activeTab === 'auth' && (
            <AuthView user={user} onLogin={handleLogin} onLogout={handleLogout} />
          )}

          {activeTab === 'architecture' && <ArchitectureView />}
        </main>
      </div>

      <footer className="site-footer">
        <div className="footer-inner">
          <span>
            © {new Date().getFullYear()} Saptagiri State Recruitment Board · ParikshaHub Platform
          </span>
          <span className="mono" style={{ fontSize: 11.5 }}>
            Proxy: /api → api-gateway:3000 · Demo credentials: demo1234
          </span>
        </div>
      </footer>

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <CheckIcon size={15} />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
