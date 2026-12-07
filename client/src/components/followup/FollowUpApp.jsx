import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import CompanySwitcher from '../CompanySwitcher';
import Footer from '../Footer';
import Icon from '../Icon';
import FuHome from './FuHome';
import FuDashboard from './FuDashboard';
import FuSettings from './FuSettings';
import FuUpdates from './FuUpdates';
import { ToastCtx, go } from './fuContext';
import '../../styles/FollowUp.css';

// Money Follow Up: the collections workspace. Its own small shell (sidebar,
// top bar, pages) on the same look as the billing app.

const PAGES = [
  { id: 'home', label: 'Follow Up', icon: 'message', title: 'Follow Up', subtitle: 'Send the WhatsApp, tap what happened, pick the next date' },
  { id: 'dashboard', label: 'Dashboard', icon: 'activity', title: 'Dashboard', subtitle: 'What is due, how old it is, and the money month by month' },
  { id: 'settings', label: 'Settings', icon: 'settings', title: 'Settings', subtitle: 'Who does what', admin: true },
];
// #/home?tab=waiting  |  #/home?q=MRM-8  |  #/dashboard  |  #/settings
const pageFromHash = () => {
  const [path, query = ''] = window.location.hash.replace(/^#\/?/, '').split('?');
  return { id: PAGES.some((p) => p.id === path) ? path : 'home', params: Object.fromEntries(new URLSearchParams(query)), at: Date.now() };
};

function FollowUpApp() {
  const { user, logout } = useAuth();
  const [route, setRoute] = useState(pageFromHash);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState(null);
  // Desktop: the sidebar is a slim icon rail; it opens while the mouse is on it
  // (or when clicked) and closes when the mouse leaves, on a click elsewhere,
  // or after picking a page.
  const [wide, setWide] = useState(false);
  const railRef = useRef(null);
  const hoverTimer = useRef(null);
  const widen = (on, wait) => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => setWide(on), wait); };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  useEffect(() => {
    if (!wide) return undefined;
    const away = (e) => { if (railRef.current && !railRef.current.contains(e.target)) setWide(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [wide]);

  useEffect(() => {
    const on = () => { setRoute(pageFromHash()); setOpen(false); };
    window.addEventListener('hashchange', on);
    if (!window.location.hash) window.history.replaceState(null, '', '#/home');
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const notify = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  const isAdmin = user?.role === 'admin';
  const page = PAGES.find((p) => p.id === (route.id === 'settings' && !isAdmin ? 'home' : route.id));

  return (
    <ToastCtx.Provider value={notify}>
      <div className="app-shell fu-app">
        <div className={`sidebar-scrim ${open ? 'show' : ''}`} onClick={() => setOpen(false)} aria-hidden="true" />
        <aside
          ref={railRef}
          className={`app-sidebar fu-rail ${open ? 'open' : ''} ${wide ? 'wide' : ''}`}
          aria-label="Main navigation"
          onMouseEnter={() => widen(true, 90)}
          onMouseLeave={() => widen(false, 220)}
          onClick={() => { if (!wide) widen(true, 0); }}
        >
          <div className="app-sidebar-header">
            <CompanySwitcher subtitle="MRM + Kangabeats collections" />
            <button className="sidebar-close" onClick={() => setOpen(false)} aria-label="Close navigation">
              <Icon name="close" size={20} />
            </button>
          </div>
          <nav className="app-sidebar-nav">
            <div className="nav-section">
              {PAGES.filter((p) => !p.admin || isAdmin).map((p) => (
                <button
                  key={p.id}
                  className={`nav-item ${page.id === p.id ? 'active' : ''}`}
                  onClick={(e) => { e.stopPropagation(); go(`#/${p.id}`); setWide(false); }}
                  title={p.label}
                  aria-current={page.id === p.id ? 'page' : undefined}
                >
                  <Icon name={p.icon} />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          </nav>
          <div className="app-sidebar-footer">
            <div className="sidebar-user">
              <div className="sidebar-avatar">{(user?.name || '?').charAt(0).toUpperCase()}</div>
              <div className="sidebar-user-text">
                <strong>{user?.name}</strong>
                <span>{user?.role === 'admin' ? 'Admin' : 'Team member'}</span>
              </div>
            </div>
            <button className="nav-item sidebar-logout" onClick={logout} title="Logout">
              <Icon name="logout" />
              <span>Logout</span>
            </button>
            <Footer variant="sidebar" />
          </div>
        </aside>

        <div className="app-main">
          <header className="app-topbar">
            <button className="topbar-menu" onClick={() => setOpen(true)} aria-label="Open navigation">
              <Icon name="menu" size={20} />
            </button>
            <div className="topbar-title">
              <h1>{page.title}</h1>
              <p>{page.subtitle}</p>
            </div>
            <FuUpdates />
          </header>
          <main className="app-content fu-content">
            {page.id === 'home' && <FuHome key={route.at} params={route.params} />}
            {page.id === 'dashboard' && <FuDashboard />}
            {page.id === 'settings' && <FuSettings />}
          </main>
        </div>

        {toast && (
          <div className={`fu-toast fu-toast-${toast.type}`} role="status" key={toast.id}>
            <Icon name={toast.type === 'error' ? 'alert' : 'check'} size={16} />
            <span>{toast.message}</span>
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}

export default FollowUpApp;
