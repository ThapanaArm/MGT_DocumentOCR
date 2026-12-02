import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { visibleNavSections, allowedModules } from '../navConfig';
import { useAppState } from '../state/AppState';
import { api, ApiError } from '../api/client';
import { getMe, type Me } from '../api/me';
import { signOut } from '../api/auth';
import type { HealthStatus, ModuleCode } from '../api/types';
import GlobalToast from './GlobalToast';

/* =====================================================================
   App shell — faithful port of the old index.html layout (.app / .sidebar
   / .topbar) rebuilt as a React component, styled by styles/legacy.css.
   ===================================================================== */

function pageTitle(pathname: string): string {
  if (pathname === '/') return 'Overview';
  if (pathname.startsWith('/import')) return 'Document Import / OCR';
  if (pathname.startsWith('/list')) return 'Document Register';
  if (pathname.startsWith('/master')) return 'Master Mapping';
  if (pathname.startsWith('/audit-log')) return 'Log';
  if (pathname.startsWith('/log')) return 'SAP Submission History';
  if (pathname.startsWith('/admin/sharepoint')) return 'SharePoint Archive';
  if (pathname.startsWith('/admin/users')) return 'Users';
  return '';
}

function pageDescription(pathname: string): string {
  if (pathname === '/') return 'Monitor document flow, OCR quality, and items that need attention.';
  if (pathname.startsWith('/import')) return 'Upload a document and let OCR prepare it for review.';
  if (pathname.startsWith('/doc/')) return 'Review extracted data, resolve mappings, and submit with confidence.';
  if (pathname.startsWith('/list')) return 'Search, filter, and continue working on your documents.';
  if (pathname.startsWith('/master')) return 'Maintain reusable mappings for faster, more accurate processing.';
  if (pathname.startsWith('/audit-log')) return 'Review important activity and changes across the system.';
  if (pathname.startsWith('/log')) return 'Track submissions and responses from SAP.';
  if (pathname.startsWith('/admin/sharepoint')) return 'Check the SharePoint connection and the files archived after posting.';
  if (pathname.startsWith('/admin/users')) return 'Users who can sign in to this site, copied from the Datawarehouse, and recent sign-ins.';
  return 'MGT Document OCR workspace';
}

// The document module a route belongs to (/import/:m, /list/:m), or null for other pages.
function moduleOfPath(pathname: string): ModuleCode | null {
  const m = pathname.match(/^\/(?:import|list)\/(AP|PODP|II|SO)\b/i);
  return m ? (m[1].toUpperCase() as ModuleCode) : null;
}

// Initials for the avatar: first letters of the first two words, else the first two characters.
function initialsOf(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// The signed-in person, shown at the foot of the sidebar. Replaces the old hard-coded address —
// name, role, company and a sign-out button, resolved from the token via /api/me.
function UserCard({ me, denied }: { me: Me | null; denied: string | null }) {
  if (denied)
    return (
      <div className="user-card">
        <div className="avatar" style={{ background: 'var(--red-bg)', color: 'var(--red)', borderColor: 'transparent' }}>
          <i className="fa-solid fa-triangle-exclamation" />
        </div>
        <div className="u-info lbl">
          <div className="u-name" style={{ color: 'var(--red)' }}>Sign-in blocked</div>
          <div className="u-sub" title={denied}>{denied}</div>
        </div>
      </div>
    );

  if (!me)
    return (
      <div className="user-card">
        <div className="avatar" style={{ opacity: 0.5 }}>…</div>
        <div className="u-info lbl">
          <div className="u-sub">Loading…</div>
        </div>
      </div>
    );

  const name = me.fullName || me.username || me.email || 'User';
  const company = me.primaryCompany?.companyName ?? '';
  const sub = [me.role, company].filter(Boolean).join(' · ');

  return (
    <div className="user-card">
      <div className="avatar" title={name}>{initialsOf(name)}</div>
      <div className="u-info lbl">
        <div className="u-name" title={name}>{name}</div>
        {sub && <div className="u-sub" title={sub}>{sub}</div>}
        {me.email && <div className="u-mail" title={me.email}>{me.email}</div>}
      </div>
      <button
        type="button"
        className="signout lbl"
        title="Sign out"
        aria-label="Sign out"
        onClick={() => void signOut()}
      >
        <i className="fa-solid fa-arrow-right-from-bracket" />
      </button>
    </div>
  );
}

// System status — small, secondary line above the user card.
function StatusLine() {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .get<HealthStatus>('/api/health')
      .then((h) => alive && setHealth(h))
      .catch(() => alive && setError(true));
    return () => {
      alive = false;
    };
  }, []);

  const ok = !error && !!health?.ok;
  const bad = error || (health != null && !health.ok);
  let text = 'Connecting to database…';
  if (bad) text = 'Database unavailable';
  else if (health)
    text = `${health.db?.db ?? 'DB'} · SAP ${health.sapMode === 'live' ? 'Live' : 'Sim'} · ${health.ocrProvider ?? 'OCR'}`;

  // Build stamps: when this page's bundle and the server's DLLs were built, so a deploy that did not
  // take effect shows at a glance (AP, 2026-11-24).
  const fe = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__.slice(5, 16).replace('T', ' ') + 'Z' : '';
  const be = health?.buildOcr ? String(health.buildOcr).slice(5) : '';
  const buildText = `FE ${fe || '—'} · BE ${be || '—'}`;
  const buildTitle = [
    `Frontend bundle built ${typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : '—'}`,
    `Backend MgtOcr.Ocr.dll ${health?.buildOcr ?? '—'} (${health?.ocrBytes ?? '?'} bytes)`,
    `Backend MgtOcr.Api.dll ${health?.buildApi ?? '—'}`,
  ].join('\n');

  return (
    <>
      <div className="status-line lbl" title={health?.db?.srv ?? text}>
        <span className="dot" style={{ background: bad ? 'var(--red)' : ok ? 'var(--brand)' : 'var(--g500)' }} />
        <span className="status-text">{text}</span>
      </div>
      <div className="status-line lbl" style={{ fontSize: 10, opacity: 0.75 }} title={buildTitle}>
        <span className="status-text">{buildText}</span>
      </div>
    </>
  );
}

// Light/dark toggle, moved out of the top bar into the sidebar foot (sun · switch · moon).
function ThemeToggle() {
  const { themeMode, toggleTheme } = useAppState();
  const dark = themeMode === 'dark';
  return (
    <div className="theme-row">
      <span className="lbl theme-label">Theme</span>
      <button
        type="button"
        className={'theme-toggle' + (dark ? ' dark' : '')}
        onClick={toggleTheme}
        role="switch"
        aria-checked={dark}
        aria-label="Toggle light/dark theme"
      >
        <i className="fa-solid fa-sun tt-sun" aria-hidden="true" />
        <i className="fa-solid fa-moon tt-moon" aria-hidden="true" />
        <span className="tt-knob" />
      </button>
    </div>
  );
}

function SidebarFoot({ me, denied }: { me: Me | null; denied: string | null }) {
  return (
    <div className="sidebar-foot" id="foot">
      <StatusLine />
      <ThemeToggle />
      <UserCard me={me} denied={denied} />
    </div>
  );
}

// Full-page screen shown INSTEAD of the app when the signed-in session can't be confirmed.
// Before, a failed /api/me (e.g. HTTP 502 while the API or database is down) only showed a small
// "Sign-in blocked" card in the sidebar while every page still rendered — empty lists that looked
// like "no documents" and buttons that could not work. Nothing is usable without a confirmed user,
// so the whole app is blocked until it is: 403 = this account has no access; anything else
// (5xx / network) = the server is unavailable, try again.
function BlockedScreen({ message, status, onRetry }: { message: string; status: number | null; onRetry: () => void }) {
  const noAccess = status === 403;
  return (
    <div
      role="alert"
      style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 16, background: 'var(--bg, var(--g50))',
      }}
    >
      <div className="card" style={{ maxWidth: 520, width: '100%' }}>
        <div className="card-b" style={{ textAlign: 'center', padding: '32px 28px' }}>
          <div
            className="avatar"
            style={{ margin: '0 auto 16px', width: 56, height: 56, fontSize: 24, background: 'var(--red-bg)', color: 'var(--red)', borderColor: 'transparent' }}
          >
            <i className={noAccess ? 'fa-solid fa-lock' : 'fa-solid fa-triangle-exclamation'} />
          </div>
          <h2 style={{ margin: '0 0 8px' }}>{noAccess ? 'No access to MGT Document OCR' : 'System unavailable'}</h2>
          <p className="hint" style={{ margin: '0 0 6px' }}>
            {noAccess
              ? 'Your account signed in, but it is not set up for this system. Please contact IT to be added.'
              : 'The server or database cannot be reached right now, so the system cannot be used. Please try again in a moment, or contact IT if it keeps happening.'}
          </p>
          <p className="hint" style={{ margin: '0 0 20px', fontSize: 12 }}>{message}</p>
          <div className="row" style={{ gap: 10, justifyContent: 'center' }}>
            {!noAccess && (
              <button type="button" className="btn primary" onClick={onRetry}>
                <i className="fa-solid fa-arrow-rotate-right" /> Try again
              </button>
            )}
            <button type="button" className="btn" onClick={() => void signOut()}>
              <i className="fa-solid fa-arrow-right-from-bracket" /> Sign out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function LoadingScreen() {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg, var(--g50))' }}>
      <span className="hint"><i className="fa-solid fa-spinner fa-spin" /> Checking your account…</span>
    </div>
  );
}

export default function AppLayout() {
  const { navCollapsed, toggleNav } = useAppState();
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => { setMobileNavOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [mobileNavOpen]);

  // Resolve the signed-in user once for the whole shell: the sidebar identity card and the
  // department-based nav both read it, so it should not be fetched twice.
  const [me, setMe] = useState<Me | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const [deniedStatus, setDeniedStatus] = useState<number | null>(null);
  const [meLoaded, setMeLoaded] = useState(false);
  const [meAttempt, setMeAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setMeLoaded(false);
    setDenied(null);
    setDeniedStatus(null);
    getMe()
      .then((m) => { if (alive) setMe(m); })
      // 403 = signed in fine but no active row in Ms_User; 5xx / network = server or DB down.
      .catch((e: unknown) => {
        if (!alive) return;
        setDenied(e instanceof Error ? e.message : 'No access');
        setDeniedStatus(e instanceof ApiError ? e.status : null);
      })
      .finally(() => { if (alive) setMeLoaded(true); });
    return () => { alive = false; };
  }, [meAttempt]);

  const sections = visibleNavSections(me);


  // Backstop for the hidden nav: opening a module route the department may not see (typed URL,
  // old bookmark) sends the user home. The API is guarded regardless. Wait for /api/me first so
  // we do not redirect during the initial load.
  // Block the whole app (no sidebar, no pages, no API calls from pages) until the user is confirmed.
  if (!meLoaded) return <LoadingScreen />;
  if (denied || !me) return <BlockedScreen message={denied || 'Could not confirm your account'} status={deniedStatus} onRetry={() => setMeAttempt((n) => n + 1)} />;

  const routeModule = moduleOfPath(location.pathname);
  if (meLoaded && me != null && routeModule != null && !allowedModules(me).includes(routeModule))
    return <Navigate to="/" replace />;

  return (
    <div className="app">
      {mobileNavOpen && (
        <button className="mobile-nav-backdrop" type="button" aria-label="Close menu" onClick={() => setMobileNavOpen(false)} />
      )}
      <aside className={'sidebar' + (navCollapsed ? ' collapsed' : '') + (mobileNavOpen ? ' mobile-open' : '')} id="sidebar">
        <button className="mobile-nav-close" type="button" aria-label="Close menu" onClick={() => setMobileNavOpen(false)}>
          <i className="fa-solid fa-xmark" />
        </button>
        <div className="sidebar-header">
          <div className="brand">
            <Link to="/" style={{ textDecoration: 'none' }}>
              <img src="/assets/logo.png" alt="MGT" className="brand-logo" />
              <b className="lbl">MGT Document OCR</b>
            </Link>
          </div>
          <button
            className="nav-toggle"
            onClick={toggleNav}
            title={navCollapsed ? 'Expand menu' : 'Collapse menu'}
            aria-label={navCollapsed ? 'Expand menu' : 'Collapse menu'}
          >
            <span className="lbl">{navCollapsed ? 'Expand' : 'Collapse'}</span>
            <span className="chev">
              <i className={`fa-solid ${navCollapsed ? 'fa-chevron-right' : 'fa-chevron-left'}`} style={{ fontSize: 14 }} />
            </span>
          </button>
          <span className="brand-subtitle lbl">Document Intake → SAP S/4HANA</span>
        </div>

        <nav className="nav" id="nav">
          {sections.map((section, i) => (
            <div key={i}>
              {section.title && <div className="nav-title lbl">{section.title}</div>}
              {section.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.to === '/'} title={item.label}>
                  <span className="ic"><i className={item.icon} /></span>
                  <span className="lbl">{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <SidebarFoot me={me} denied={denied} />
      </aside>

      <div className="main">
        <div className="topbar">
          <button
            className="mobile-nav-trigger"
            type="button"
            aria-label="Open menu"
            aria-expanded={mobileNavOpen}
            aria-controls="sidebar"
            onClick={() => setMobileNavOpen(true)}
          >
            <i className="fa-solid fa-bars" />
          </button>
          <div className="page-heading">
            <h1 id="pageTitle">{pageTitle(location.pathname)}</h1>
            <p>{pageDescription(location.pathname)}</p>
          </div>
          <div className="sp" />
          <Link className="btn sm start-document" to="/">
            <i className="fa-solid fa-arrow-rotate-right" /> Start New Document
          </Link>
        </div>

        <div className="content" id="content">
          {/* .content is the full-width scroll pane (so its scrollbar sits at the window edge, not
              floating mid-screen); .content-inner caps the readable width so tables/cards don't
              stretch edge-to-edge. me is threaded to child routes via context so the Sales Order
              page can branch Customer matching by company: MGT -> Zoho CRM, others -> SAP. */}
          <div className="content-inner">
            <Outlet context={{ me }} />
          </div>
        </div>
      </div>

      <GlobalToast />
      <div className="busy-indicator" id="busyIndicator">
        <span className="hg"><i className="fa-solid fa-hourglass-half" /></span> Processing…
      </div>
    </div>
  );
}
