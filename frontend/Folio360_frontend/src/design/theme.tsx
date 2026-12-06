import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ThemePreference } from '@/types/api';

type ResolvedTheme = 'light' | 'dark';

export interface SetThemeOptions {
  syncServer?: boolean;
}

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference, options?: SetThemeOptions) => void;
  toggleTheme: () => void;
  registerServerSync: (handler: ((theme: ThemePreference) => void) | null) => void;
}

const STORAGE_KEY = 'f360_theme';

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage access restrictions
  }
  return 'light';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPreference] = useState<ThemePreference>(() => readStoredPreference());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const serverSyncRef = useRef<((theme: ThemePreference) => void) | null>(null);

  const resolvedTheme: ResolvedTheme = preference === 'system' ? systemTheme : preference;

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const handler = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light');
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolvedTheme);
    root.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  const registerServerSync = useCallback(
    (handler: ((theme: ThemePreference) => void) | null) => {
      serverSyncRef.current = handler;
    },
    [],
  );

  const setTheme = useCallback((next: ThemePreference, options?: SetThemeOptions) => {
    const root = document.documentElement;
    root.classList.add('f360-theme-switching');
    const resolved = next === 'system' ? getSystemTheme() : next;
    root.setAttribute('data-theme', resolved);
    root.style.colorScheme = resolved;
    setPreference(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage write errors
    }
    if (options?.syncServer !== false && serverSyncRef.current) {
      serverSyncRef.current(next);
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        root.classList.remove('f360-theme-switching');
      });
    });
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(resolvedTheme === 'light' ? 'dark' : 'light');
  }, [resolvedTheme, setTheme]);

  const contextValue = useMemo<ThemeContextValue>(
    () => ({ preference, resolvedTheme, setTheme, toggleTheme, registerServerSync }),
    [preference, resolvedTheme, setTheme, toggleTheme, registerServerSync],
  );

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
