import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Tenant, TenantContext } from "@ruidong/shared";
import { api } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";

interface TenantContextValue {
  currentTenant: Tenant | null;
  tenants: Tenant[];
  loading: boolean;
  error: string | null;
  refreshTenants: () => Promise<void>;
  switchTenant: (tenantId: string, options?: SwitchTenantOptions) => Promise<void>;
  createTenant: (input: { name: string; slug?: string }) => Promise<void>;
}

interface SwitchTenantOptions {
  replacePath?: string | null;
}

interface TenantRefreshTask {
  userId: string;
  promise: Promise<void>;
}

const TenantContextState = createContext<TenantContextValue | null>(null);

export function TenantProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [currentTenant, setCurrentTenant] = useState<Tenant | null>(null);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(() => Boolean(user));
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const activeUserIdRef = useRef<string | null>(user?.id ?? null);
  const loadedUserIdRef = useRef<string | null>(null);
  const refreshTaskRef = useRef<TenantRefreshTask | null>(null);
  activeUserIdRef.current = user?.id ?? null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyContext = useCallback((context: TenantContext) => {
    const nextTenant = context.currentTenant ?? null;
    setCurrentTenant(nextTenant);
    setTenants(Array.isArray(context.tenants) ? context.tenants : []);
    api.setTenantId(nextTenant?.id ?? null);
  }, []);

  const refreshTenants = useCallback(() => {
    const userId = user?.id;
    if (!userId) return Promise.resolve();

    const activeTask = refreshTaskRef.current;
    if (activeTask?.userId === userId) return activeTask.promise;

    const isCurrentUser = () => mountedRef.current && activeUserIdRef.current === userId;
    const isInitialLoad = loadedUserIdRef.current !== userId;

    const task = (async () => {
      if (isInitialLoad) {
        setLoading(true);
      }
      setError(null);
      try {
        const context = await api.get<TenantContext>("/tenants/context");
        if (isCurrentUser()) {
          loadedUserIdRef.current = userId;
          applyContext(context);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "Workspace information failed to load";
        if (message.includes("无权访问该团队")) {
          if (!isCurrentUser()) return;
          try {
            api.setTenantId(null);
            const context = await api.get<TenantContext>("/tenants/context", { skipTenantHeader: true });
            if (isCurrentUser()) {
              loadedUserIdRef.current = userId;
              applyContext(context);
            }
            return;
          } catch (retryErr) {
            if (isCurrentUser()) {
              setError(retryErr instanceof Error ? retryErr.message : message);
            }
            return;
          }
        }
        if (isCurrentUser()) {
          setError(message);
        }
      } finally {
        if (isInitialLoad && isCurrentUser()) {
          setLoading(false);
        }
      }
    })();
    refreshTaskRef.current = { userId, promise: task };
    const clearTask = () => {
      if (refreshTaskRef.current?.promise === task) {
        refreshTaskRef.current = null;
      }
    };
    void task.then(clearTask, clearTask);
    return task;
  }, [applyContext, user?.id]);

  const switchTenant = useCallback(
    async (tenantId: string, options?: SwitchTenantOptions) => {
      const context = await api.post<TenantContext>(`/tenants/${tenantId}/switch`);
      applyContext(context);
      if (options?.replacePath) {
        window.history.replaceState(window.history.state, "", options.replacePath);
      }
      window.location.reload();
    },
    [applyContext],
  );

  const createTenant = useCallback(
    async (input: { name: string; slug?: string }) => {
      const tenant = await api.post<Tenant>("/tenants", {
        name: input.name,
        slug: input.slug || undefined,
      });
      const context = await api.post<TenantContext>(`/tenants/${tenant.id}/switch`);
      applyContext(context);
      window.location.reload();
    },
    [applyContext],
  );

  useEffect(() => {
    if (!user) {
      loadedUserIdRef.current = null;
      refreshTaskRef.current = null;
      setCurrentTenant(null);
      setTenants([]);
      setError(null);
      setLoading(false);
      api.setTenantId(null);
      return;
    }
    void refreshTenants();
  }, [user, refreshTenants]);

  useEffect(() => {
    if (!user) return;

    const refreshWhenActive = () => {
      void refreshTenants();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") {
        refreshWhenActive();
      }
    };

    window.addEventListener("focus", refreshWhenActive);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refreshWhenActive);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [user, refreshTenants]);

  const value = useMemo<TenantContextValue>(
    () => ({
      currentTenant,
      tenants,
      loading,
      error,
      refreshTenants,
      switchTenant,
      createTenant,
    }),
    [currentTenant, tenants, loading, error, refreshTenants, switchTenant, createTenant],
  );

  return (
    <TenantContextState.Provider value={value}>
      {children}
    </TenantContextState.Provider>
  );
}

export function useTenantContext() {
  const context = useContext(TenantContextState);
  if (!context) {
    throw new Error("useTenantContext must be used inside TenantProvider");
  }
  return context;
}

export function useOptionalTenantContext() {
  return useContext(TenantContextState);
}
