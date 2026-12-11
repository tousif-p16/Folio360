import React, { useEffect, useRef } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Info,
  Trash2,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import type { DashboardSummary } from '@/types/api';
import {
  useNotifications,
  type NotificationTone,
} from './NotificationContext';

interface NavbarNotificationCenterProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  pendingReviewsCount: number;
  recentActivity: DashboardSummary['recent_activity'];
}

function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 15) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(timestampMs).toLocaleDateString();
}

function getToneMeta(tone: NotificationTone): {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeClasses: string;
  accentBarClass: string;
} {
  if (tone === 'success') {
    return {
      label: 'Success',
      icon: CheckCircle2,
      badgeClasses:
        'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
      accentBarClass: 'bg-emerald-500',
    };
  }
  if (tone === 'error') {
    return {
      label: 'Attention',
      icon: AlertCircle,
      badgeClasses:
        'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-text)]',
      accentBarClass: 'bg-[var(--danger-text)]',
    };
  }
  return {
    label: 'Notice',
    icon: Info,
    badgeClasses:
      'border-[var(--border-accent)] bg-[var(--bg-secondary)] text-[var(--accent)]',
    accentBarClass: 'bg-[var(--accent)]',
  };
}

export const NavbarNotificationCenter: React.FC<NavbarNotificationCenterProps> = ({
  open,
  onToggle,
  onClose,
  pendingReviewsCount,
  recentActivity,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const {
    notifications,
    activeToast,
    unreadCount,
    dismissToast,
    pauseAutoDismiss,
    resumeAutoDismiss,
    removeNotification,
    clearAll,
    setPanelOpen,
  } = useNotifications();

  useEffect(() => {
    setPanelOpen(open);
  }, [open, setPanelOpen]);

  useEffect(() => {
    if (!open) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  const showDot = unreadCount > 0 || pendingReviewsCount > 0;
  const activeToastMeta = activeToast ? getToneMeta(activeToast.tone) : null;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-label="Recent activity and reviews"
        aria-expanded={open}
        className="relative flex h-10 w-10 sm:h-9 sm:w-9 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <Bell className="h-4 w-4" strokeWidth={1.75} />
        {unreadCount > 0 ? (
          <span
            aria-label={`${unreadCount} unread notifications`}
            className="pointer-events-none absolute -right-0.5 -top-0.5 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono text-[9px] font-semibold text-[var(--accent-fg)]"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        ) : showDot ? (
          <span className="pointer-events-none absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
        ) : null}
      </button>

      {/* Single latest-only floating pop-up anchored beneath the Bell icon */}
      {!open && activeToast && activeToastMeta && (
        <div
          key={activeToast.id}
          role={activeToast.tone === 'error' ? 'alert' : 'status'}
          aria-live={activeToast.tone === 'error' ? 'assertive' : 'polite'}
          data-testid="navbar-notification-toast"
          onMouseEnter={pauseAutoDismiss}
          onMouseLeave={resumeAutoDismiss}
          className="f360-popdown-reveal fixed inset-x-3 top-[64px] z-50 overflow-hidden rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)]/95 shadow-2xl backdrop-blur-md sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2.5 sm:w-[22rem]"
        >
          <div className={`h-0.5 w-full ${activeToastMeta.accentBarClass}`} />
          <div className="flex items-start gap-3 p-3.5 pr-3">
            <div
              className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${activeToastMeta.badgeClasses}`}
            >
              <activeToastMeta.icon className="h-3.5 w-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                {activeToast.title ?? activeToastMeta.label}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--text-primary)]">
                {activeToast.message}
              </p>
            </div>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Dismiss notification"
              className="shrink-0 cursor-pointer rounded-full p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Bell Dropdown History Panel */}
      {open && (
        <div
          data-testid="navbar-notification-panel"
          className="f360-popdown-reveal fixed inset-x-3 top-[64px] z-50 overflow-hidden rounded-xl border border-[var(--border-medium)] bg-[var(--surface-elevated)] shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[22rem]"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-primary)]">
                Notifications
              </span>
              {notifications.length > 0 && (
                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-main)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                  {notifications.length}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-main)] hover:text-[var(--text-primary)]"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear all
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close notifications"
                className="cursor-pointer rounded-full p-1 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-main)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="max-h-96 overflow-y-auto p-4">
            {pendingReviewsCount > 0 && (
              <Link
                to="/workspace/documents"
                onClick={onClose}
                className="mb-3 block rounded-lg border border-[var(--border-accent)] bg-[var(--bg-secondary)] px-3 py-2 text-xs text-[var(--text-primary)] hover:opacity-90"
              >
                {pendingReviewsCount} document awaiting OCR review
              </Link>
            )}

            {notifications.length === 0 ? (
              <p className="py-3 text-center text-xs text-[var(--text-secondary)]">
                No notifications yet. Actions like saving, uploading, or copying will appear here.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)]">
                {notifications.map((item) => {
                  const meta = getToneMeta(item.tone);
                  const Icon = meta.icon;
                  return (
                    <li
                      key={item.id}
                      className="flex items-start gap-2.5 py-2.5 first:pt-0 last:pb-0"
                    >
                      <span
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${meta.badgeClasses}`}
                      >
                        <Icon className="h-3 w-3" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs leading-snug text-[var(--text-primary)]">
                          {item.message}
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                          {item.title ?? meta.label} · {formatRelativeTime(item.createdAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeNotification(item.id)}
                        aria-label={`Remove notification: ${item.message}`}
                        className="shrink-0 cursor-pointer rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {recentActivity.length > 0 && (
              <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Recent Activity
                </p>
                <ul className="mt-2 divide-y divide-[var(--border-subtle)]">
                  {recentActivity.slice(0, 4).map((ev) => (
                    <li key={ev.id} className="py-2 text-xs last:pb-0">
                      <p className="text-[var(--text-primary)]">{ev.label}</p>
                      <p className="mt-0.5 font-mono text-[10px] uppercase text-[var(--text-secondary)]">
                        {ev.verb} · {ev.entity_type}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
