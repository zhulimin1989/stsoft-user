import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@/lib/api-client";
import { useAuth } from "@/hooks/use-auth";

export interface TokenPlanScope {
  tenantId: string;
  scopeType: "personal";
  displayName: string;
}

interface TokenPlanContextValue {
  scope: TokenPlanScope | null;
  tenantId: string | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const TokenPlanContext = createContext<TokenPlanContextValue | null>(null);

export function TokenPlanProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const [scope, setScope] = useState<TokenPlanScope | null>(null);
  const [loading, setLoading] = useState(authLoading);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!user?.id) {
      setScope(null);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const nextScope = await api.get<TokenPlanScope>("/token-plan/context", {
        skipTenantHeader: true,
      });
      setScope(nextScope);
    } catch (err) {
      setScope(null);
      setError(err instanceof Error ? err.message : "TokenPlan context unavailable");
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    if (authLoading) {
      setLoading(true);
      return;
    }
    void refresh();
  }, [authLoading, refresh]);

  const value = useMemo<TokenPlanContextValue>(
    () => ({
      scope,
      tenantId: scope?.tenantId ?? null,
      loading,
      error,
      refresh,
    }),
    [error, loading, refresh, scope],
  );

  return <TokenPlanContext.Provider value={value}>{children}</TokenPlanContext.Provider>;
}

export function useTokenPlanContext(): TokenPlanContextValue {
  const context = useContext(TokenPlanContext);
  if (!context) {
    throw new Error("useTokenPlanContext must be used inside TokenPlanProvider");
  }
  return context;
}
