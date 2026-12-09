import { useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import type { NotificationItem } from '../types.ts';
import { formatShortDate, isSafeExternalUrl } from '../utils/format.ts';

interface HeaderProps {
  searchQuery: string;
  setSearchQuery: (q: string) => void;
}

export default function Header({ searchQuery, setSearchQuery }: HeaderProps) {
  const location = useLocation();
  const isHome = location.pathname === '/';

  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifTab, setNotifTab] = useState<'all' | 'unread'>('all');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/notifications');
        const json = await res.json();
        if (active && json?.success && Array.isArray(json.data)) {
          const readIds: string[] = JSON.parse(localStorage.getItem('mm_read_notifications') || '[]');
          setNotifications(
            json.data.map((n: NotificationItem) => ({
              ...n,
              read: readIds.includes(n.id),
            }))
          );
        }
      } catch {
        // ignore network errors
      }
    })();
    return () => {
      active = false;
    };
  }, [notifOpen]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  const markRead = (id: string) => {
    const next = notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
    setNotifications(next);
    localStorage.setItem('mm_read_notifications', JSON.stringify(next.filter((n) => n.read).map((n) => n.id)));
  };

  const markAllRead = () => {
    const next = notifications.map((n) => ({ ...n, read: true }));
    setNotifications(next);
    localStorage.setItem('mm_read_notifications', JSON.stringify(next.map((n) => n.id)));
  };

  const filteredNotifications = notifTab === 'unread' ? notifications.filter((n) => !n.read) : notifications;

  return (
    <>
      <header className="mm-header">
        <div className={`mm-header-top ${isHome ? '' : 'mm-header-top-compact'}`}>
          <div className="mm-header-left">
            <button
              type="button"
              className="mm-menu-btn"
              onClick={() => setMenuOpen(true)}
              aria-label="Open Menu"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>

            <Link to="/" className="mm-brand-link">
              <div className="mm-brand">
                <h1>
                  <span className="mm-brand-primary">FREEKY</span>{' '}
                  <span className="mm-brand-secondary">STUDY</span>
                </h1>
              </div>
            </Link>
          </div>

          <div className="mm-header-right">
            <button
              type="button"
              className="mm-menu-btn"
              onClick={() => {
                setNotifOpen(true);
                setMenuOpen(false);
              }}
              aria-label="Notifications"
            >
              <span className="material-symbols-outlined">notifications</span>
              {unreadCount > 0 && <span className="mm-notification-badge-dot" />}
            </button>
          </div>
        </div>

        {isHome && (
          <div className="mm-search-wrapper">
            <span className="material-symbols-outlined mm-search-icon">search</span>
            <input
              type="text"
              className="mm-search-input"
              placeholder="Search your batch..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="mm-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
              >
                <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
                  close
                </span>
              </button>
            )}
          </div>
        )}
      </header>

      {/* Navigation Drawer */}
      <div
        className={`mm-nav-overlay ${menuOpen ? 'mm-nav-overlay-open' : ''}`}
        onClick={() => setMenuOpen(false)}
      />
      <aside className={`mm-navigation ${menuOpen ? 'mm-navigation-open' : ''}`}>
        <div className="mm-nav-header">
          <div className="mm-nav-logo">
            <div className="mm-nav-logo-image">
              <span className="material-symbols-outlined">school</span>
            </div>
            <div className="mm-nav-brand">
              <h2>
                <span>FREEKY</span> <strong>STUDY</strong>
              </h2>
            </div>
          </div>
          <button
            type="button"
            className="mm-nav-close"
            onClick={() => setMenuOpen(false)}
            aria-label="Close Menu"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <nav className="mm-nav-links">
          <div className="mm-nav-section-title">MAIN MENU</div>

          <NavLink
            to="/"
            end
            onClick={() => setMenuOpen(false)}
            className={({ isActive }) => `mm-nav-link ${isActive ? 'mm-nav-link-active' : ''}`}
          >
            <span className="material-symbols-outlined">home</span>
            <span>Home</span>
          </NavLink>

          <NavLink
            to="/saved"
            onClick={() => setMenuOpen(false)}
            className={({ isActive }) => `mm-nav-link ${isActive ? 'mm-nav-link-active' : ''}`}
          >
            <span className="material-symbols-outlined">bookmark</span>
            <span>Saved Batches</span>
          </NavLink>

          <div className="mm-nav-section-title mm-nav-section-community">COMMUNITY</div>

          <a
            href="https://whatsapp.com/channel/0029VbA8t5HLNSaD1XYLqy0U"
            target="_blank"
            rel="noopener noreferrer"
            className="mm-nav-link mm-nav-whatsapp"
          >
            <span className="material-symbols-outlined">chat</span>
            <span>Join WhatsApp</span>
            <span className="material-symbols-outlined mm-nav-external">open_in_new</span>
          </a>

          <a
            href="https://t.me/Pwbypassstudy"
            target="_blank"
            rel="noopener noreferrer"
            className="mm-nav-link mm-nav-telegram"
          >
            <span className="material-symbols-outlined">send</span>
            <span>Join Telegram</span>
            <span className="material-symbols-outlined mm-nav-external">open_in_new</span>
          </a>

          <a
            href="https://youtube.com/@freeky_study?si=Wr5l8PYOFON3fL14"
            target="_blank"
            rel="noopener noreferrer"
            className="mm-nav-link mm-nav-youtube"
          >
            <span className="material-symbols-outlined">smart_display</span>
            <span>Join YouTube</span>
            <span className="material-symbols-outlined mm-nav-external">open_in_new</span>
          </a>
        </nav>

        <div className="mm-nav-bottom">
          <button
            type="button"
            className="mm-nav-link mm-nav-developer mm-nav-stats-btn"
            onClick={() => {
              setAboutOpen(true);
              setMenuOpen(false);
            }}
          >
            <span className="material-symbols-outlined">school</span>
            <span>FREEKY STUDY</span>
          </button>
        </div>
      </aside>

      {/* Notifications Drawer */}
      <div
        className={`mm-notif-overlay ${notifOpen ? 'mm-notif-overlay-open' : ''}`}
        onClick={() => setNotifOpen(false)}
      />
      <aside
        className={`mm-notif-drawer ${notifOpen ? 'mm-notif-drawer-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
      >
        <div className="mm-notif-drawer-header">
          <div className="mm-notification-title-group">
            <div className="mm-notif-header-icon-box">
              <span className="material-symbols-outlined">notifications</span>
            </div>
            <div className="mm-notif-header-text">
              <h2>Notifications</h2>
              <small>LATEST UPDATES & ALERTS</small>
            </div>
          </div>
          <button
            type="button"
            className="mm-nav-close"
            onClick={() => setNotifOpen(false)}
            aria-label="Close Notifications"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="mm-notification-bar">
          <div className="mm-notification-tabs">
            <button
              type="button"
              className={`mm-notif-tab ${notifTab === 'all' ? 'mm-notif-tab-active' : ''}`}
              onClick={() => setNotifTab('all')}
            >
              All ({notifications.length})
            </button>
            <button
              type="button"
              className={`mm-notif-tab ${notifTab === 'unread' ? 'mm-notif-tab-active' : ''}`}
              onClick={() => setNotifTab('unread')}
            >
              Unread ({unreadCount})
            </button>
          </div>
          {unreadCount > 0 && (
            <button type="button" className="mm-notif-mark-all" onClick={markAllRead}>
              Mark all read
            </button>
          )}
        </div>

        <div className="mm-notification-content">
          {filteredNotifications.length === 0 ? (
            <div className="mm-notification-empty">
              <span className="material-symbols-outlined">notifications_off</span>
              <p>No {notifTab === 'unread' ? 'unread ' : ''}notifications</p>
            </div>
          ) : (
            <div className="mm-notification-list">
              {filteredNotifications.map((n) => {
                const safeLink = isSafeExternalUrl(n.action_button_link);
                return (
                  <div
                    key={n.id}
                    className={`mm-notification-card ${n.read ? '' : 'mm-notification-unread'}`}
                    onClick={() => markRead(n.id)}
                  >
                    <div className="mm-notif-card-header">
                      <div className="mm-notif-meta-tags">
                        {n.platform && <span className="mm-notif-platform-tag">{n.platform}</span>}
                      </div>
                      <span className="mm-notif-time">{formatShortDate(n.createdAt) || 'Recently'}</span>
                    </div>
                    {n.image && (
                      <div className="mm-notif-img-wrapper">
                        <img
                          src={n.image}
                          alt={n.title}
                          className="mm-notif-img"
                          referrerPolicy="no-referrer"
                        />
                      </div>
                    )}
                    <div className="mm-notif-body">
                      <h4>{n.title}</h4>
                      {n.message && <p>{n.message}</p>}
                    </div>
                    {safeLink && (
                      <a
                        href={safeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mm-notif-action-link"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span>{n.action_button_name || 'Open Link'}</span>
                        <span className="material-symbols-outlined">open_in_new</span>
                      </a>
                    )}
                    {!n.read && <span className="mm-notif-dot" />}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Portal Info Modal */}
      {aboutOpen && (
        <div
          className="mm-stats-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAboutOpen(false);
          }}
        >
          <div className="mm-stats-modal mm-dev-modal">
            <div className="mm-dev-modal-glow-bar" />
            <div className="mm-stats-header">
              <h2>FREEKY STUDY</h2>
              <button
                type="button"
                className="mm-stats-close"
                onClick={() => setAboutOpen(false)}
                aria-label="Close"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>
            <div className="mm-dev-card">
              <div className="mm-dev-avatar-wrapper">
                <div className="mm-dev-avatar-ring" />
                <div className="mm-dev-avatar">FS</div>
              </div>
              <div className="mm-dev-name-container">
                <h3 className="mm-dev-name">FREEKY STUDY</h3>
                <span className="material-symbols-outlined mm-dev-verified" title="FREEKY STUDY">
                  verified
                </span>
              </div>
              <div className="mm-dev-badge">
                <span className="material-symbols-outlined" style={{ fontSize: '14px' }}>
                  school
                </span>
                <span>STUDY PORTAL</span>
              </div>
              <p className="mm-dev-bio">
                Study & learning portal preserving batch catalogs, chapters, notes, DPPs, and
                direct video destinations.
              </p>
              <div className="mm-dev-actions">
                <a
                  href="https://whatsapp.com/channel/0029VbA8t5HLNSaD1XYLqy0U"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mm-dev-social-btn mm-dev-btn-contact"
                >
                  <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
                    chat
                  </span>
                  <span>Whatsapp</span>
                </a>
                <button
                  type="button"
                  className="mm-dev-social-btn mm-dev-btn-close"
                  onClick={() => setAboutOpen(false)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
