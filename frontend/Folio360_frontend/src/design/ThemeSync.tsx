import React, { useEffect, useRef } from 'react';
import { useAuth } from '@/app/AuthContext';
import { useTheme } from '@/design/theme';
import { profileService } from '@/services/api';

/**
 * Synchronizes active theme changes to the backend preferences API when authenticated
 * and loads the user's persisted theme preference when a session starts.
 */
export const ThemeSync: React.FC = () => {
  const { user, isAuthenticated } = useAuth();
  const { setTheme, registerServerSync } = useTheme();
  const syncedUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      registerServerSync(null);
      syncedUserIdRef.current = null;
      return;
    }

    registerServerSync((nextTheme) => {
      void profileService.updatePreferences({ theme: nextTheme }).catch(() => {
        // Non-fatal: localStorage preserves theme choice if offline
      });
    });

    return () => {
      registerServerSync(null);
    };
  }, [isAuthenticated, registerServerSync]);

  useEffect(() => {
    if (!isAuthenticated || !user?.id || syncedUserIdRef.current === user.id) {
      return;
    }
    syncedUserIdRef.current = user.id;
    let active = true;
    void profileService
      .getPreferences()
      .then((prefs) => {
        if (active && prefs?.theme) {
          setTheme(prefs.theme, { syncServer: false });
        }
      })
      .catch(() => {
        // Keep current local theme if preference fetch fails
      });
    return () => {
      active = false;
    };
  }, [isAuthenticated, user?.id, setTheme]);

  return null;
};
