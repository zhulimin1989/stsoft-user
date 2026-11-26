import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { getAuthConfig } from '@/features/auth/auth-config';
import { changeAppLanguage, normalizeAppLanguage } from '@/i18n';
import { useAuthStore, type AuthState } from '@/stores/auth-store';

// 保持向后兼容的 useAuth() hook — 底层已迁移到 Zustand
export function useAuth(): AuthState {
  return useAuthStore();
}

function isSessionOptionalPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname.startsWith('/login') ||
    pathname.startsWith('/register') ||
    pathname.startsWith('/auth-callback') ||
    pathname.startsWith('/sso/authorize') ||
    pathname.startsWith('/payment/') ||
    pathname.startsWith('/models') ||
    pathname.startsWith('/docs')
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const refresh = useAuthStore((state) => state.refresh);
  const user = useAuthStore((state) => state.user);
  const loading = useAuthStore((state) => state.loading);
  const lastCheckMode = useRef<'public' | 'protected' | null>(null);

  useEffect(() => {
    const publicPath = isSessionOptionalPath(location.pathname);
    const mode = publicPath ? 'public' : 'protected';
    if (lastCheckMode.current === mode) return;
    lastCheckMode.current = mode;
    void refresh({ refreshOnUnauthorized: !publicPath });
  }, [location.pathname, refresh]);

  useEffect(() => {
    if (loading) return;
    const accountLanguage = normalizeAppLanguage(user?.preferredLanguage);
    void changeAppLanguage(accountLanguage ?? getAuthConfig().locale);
  }, [loading, user?.preferredLanguage]);

  return <>{children}</>;
}
