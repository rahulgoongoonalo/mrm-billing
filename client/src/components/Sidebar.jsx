import React from 'react';
import { useApp } from '../contexts/AppContext';
import { useAuth } from '../contexts/AuthContext';
import { NAV_GROUPS } from '../navigation';
import Icon from './Icon';
import useHoverRail from '../hooks/useHoverRail';
import Footer from './Footer';
import CompanySwitcher from './CompanySwitcher';

function Sidebar({ activeView, onNavigate, open, onClose }) {
  const { settings } = useApp();
  const { user, logout } = useAuth();
  const { financialYear } = settings;
  const { railClass, railProps, close: closeRail } = useHoverRail();

  return (
    <>
      <div
        className={`sidebar-scrim ${open ? 'show' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside {...railProps} className={`app-sidebar ${railClass} ${open ? 'open' : ''}`} aria-label="Main navigation">
        <div className="app-sidebar-header">
          <CompanySwitcher subtitle={`FY ${financialYear.startYear}–${financialYear.endYear}`} />
          <button className="sidebar-close" onClick={onClose} aria-label="Close navigation">
            <Icon name="close" size={20} />
          </button>
        </div>

        <nav className="app-sidebar-nav">
          {NAV_GROUPS.map((group) => (
            <div className="nav-section" key={group.title}>
              <div className="nav-section-title">{group.title}</div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  className={`nav-item ${activeView === item.id ? 'active' : ''}`}
                  onClick={(e) => { e.stopPropagation(); onNavigate(item.id); closeRail(); }}
                  title={item.label}
                  aria-current={activeView === item.id ? 'page' : undefined}
                >
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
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
    </>
  );
}

export default Sidebar;
