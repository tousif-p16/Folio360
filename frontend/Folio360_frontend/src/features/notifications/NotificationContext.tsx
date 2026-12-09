import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type NotificationTone = 'success' | 'error' | 'info';

export interface WorkspaceNotification {
  id: string;
  tone: NotificationTone;
  message: string;
  title?: string;
  createdAt: number;
  read: boolean;
}

export interface NotifyOptions {
  tone: NotificationTone;
  message: string;
  title?: string;
  durationMs?: number;
}

export interface NotificationContextValue {
  hasHost: boolean;
  notifications: WorkspaceNotification[];
  activeToast: WorkspaceNotification | null;
  unreadCount: number;
  notify: (options: NotifyOptions) => void;
  notifySuccess: (message: string, title?: string) => void;
  notifyError: (message: string, title?: string) => void;
  notifyInfo: (message: string, title?: string) => void;
  dismissToast: () => void;
  pauseAutoDismiss: () => void;
  resumeAutoDismiss: () => void;
  markAllRead: () => void;
  removeNotification: (id: string) => void;
  clearAll: () => void;
  setPanelOpen: (open: boolean) => void;
}

const MAX_NOTIFICATION_HISTORY = 50;
const DEFAULT_SUCCESS_DURATION_MS = 4000;
const DEFAULT_ERROR_DURATION_MS = 5000;

const NOOP_CONTEXT: NotificationContextValue = {
  hasHost: false,
  notifications: [],
  activeToast: null,
  unreadCount: 0,
  notify: () => undefined,
  notifySuccess: () => undefined,
  notifyError: () => undefined,
  notifyInfo: () => undefined,
  dismissToast: () => undefined,
  pauseAutoDismiss: () => undefined,
  resumeAutoDismiss: () => undefined,
  markAllRead: () => undefined,
  removeNotification: () => undefined,
  clearAll: () => undefined,
  setPanelOpen: () => undefined,
};

const NotificationContext = createContext<NotificationContextValue>(NOOP_CONTEXT);

let fallbackSeq = 0;
function createNotificationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackSeq += 1;
  return `notif-${Date.now()}-${fallbackSeq}`;
}

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [notifications, setNotifications] = useState<WorkspaceNotification[]>([]);
  const [activeToast, setActiveToast] = useState<WorkspaceNotification | null>(null);

  const panelOpenRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const activeToastDurationRef = useRef<number>(DEFAULT_SUCCESS_DURATION_MS);
  const lastNotifiedRef = useRef<{ tone: NotificationTone; message: string; at: number } | null>(
    null,
  );

  const clearDismissTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleDismiss = useCallback(
    (toastId: string, durationMs: number) => {
      clearDismissTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setActiveToast((current) => (current?.id === toastId ? null : current));
      }, durationMs);
    },
    [clearDismissTimer],
  );

  useEffect(() => {
    return () => {
      clearDismissTimer();
    };
  }, [clearDismissTimer]);

  const notify = useCallback(
    ({ tone, message, title, durationMs }: NotifyOptions) => {
      const cleaned = message.trim();
      if (!cleaned) return;

      const now = Date.now();
      const prev = lastNotifiedRef.current;
      if (prev && prev.tone === tone && prev.message === cleaned && now - prev.at < 500) {
        return;
      }
      lastNotifiedRef.current = { tone, message: cleaned, at: now };

      const resolvedDuration =
        durationMs ??
        (tone === 'error' ? DEFAULT_ERROR_DURATION_MS : DEFAULT_SUCCESS_DURATION_MS);
      const isPanelOpen = panelOpenRef.current;

      const entry: WorkspaceNotification = {
        id: createNotificationId(),
        tone,
        message: cleaned,
        title,
        createdAt: now,
        read: isPanelOpen,
      };

      setNotifications((prev) => [entry, ...prev].slice(0, MAX_NOTIFICATION_HISTORY));

      // If bell panel is currently open, keep history updated without showing overlapping toast
      if (isPanelOpen) {
        clearDismissTimer();
        setActiveToast(null);
        return;
      }

      // Immediately replace any earlier toast so only the latest notification is visible
      activeToastDurationRef.current = resolvedDuration;
      setActiveToast(entry);
      scheduleDismiss(entry.id, resolvedDuration);
    },
    [clearDismissTimer, scheduleDismiss],
  );

  const notifySuccess = useCallback(
    (message: string, title?: string) => {
      notify({ tone: 'success', message, title });
    },
    [notify],
  );

  const notifyError = useCallback(
    (message: string, title?: string) => {
      notify({ tone: 'error', message, title });
    },
    [notify],
  );

  const notifyInfo = useCallback(
    (message: string, title?: string) => {
      notify({ tone: 'info', message, title });
    },
    [notify],
  );

  const dismissToast = useCallback(() => {
    clearDismissTimer();
    setActiveToast(null);
  }, [clearDismissTimer]);

  const pauseAutoDismiss = useCallback(() => {
    clearDismissTimer();
  }, [clearDismissTimer]);

  const resumeAutoDismiss = useCallback(() => {
    if (!activeToast) return;
    scheduleDismiss(activeToast.id, Math.min(activeToastDurationRef.current, 2500));
  }, [activeToast, scheduleDismiss]);

  const markAllRead = useCallback(() => {
    setNotifications((prev) =>
      prev.some((n) => !n.read) ? prev.map((n) => (n.read ? n : { ...n, read: true })) : prev,
    );
  }, []);

  const removeNotification = useCallback(
    (id: string) => {
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      setActiveToast((current) => {
        if (current?.id === id) {
          clearDismissTimer();
          return null;
        }
        return current;
      });
    },
    [clearDismissTimer],
  );

  const clearAll = useCallback(() => {
    clearDismissTimer();
    setNotifications([]);
    setActiveToast(null);
  }, [clearDismissTimer]);

  const setPanelOpen = useCallback(
    (open: boolean) => {
      panelOpenRef.current = open;
      if (open) {
        clearDismissTimer();
        setActiveToast(null);
        markAllRead();
      }
    },
    [clearDismissTimer, markAllRead],
  );

  const unreadCount = useMemo(
    () => notifications.reduce((acc, item) => (item.read ? acc : acc + 1), 0),
    [notifications],
  );

  const value = useMemo<NotificationContextValue>(
    () => ({
      hasHost: true,
      notifications,
      activeToast,
      unreadCount,
      notify,
      notifySuccess,
      notifyError,
      notifyInfo,
      dismissToast,
      pauseAutoDismiss,
      resumeAutoDismiss,
      markAllRead,
      removeNotification,
      clearAll,
      setPanelOpen,
    }),
    [
      notifications,
      activeToast,
      unreadCount,
      notify,
      notifySuccess,
      notifyError,
      notifyInfo,
      dismissToast,
      pauseAutoDismiss,
      resumeAutoDismiss,
      markAllRead,
      removeNotification,
      clearAll,
      setPanelOpen,
    ],
  );

  return (
    <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
  );
};

export function useNotifications(): NotificationContextValue {
  return useContext(NotificationContext);
}
