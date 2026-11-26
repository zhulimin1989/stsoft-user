import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { Suspense, useEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Toaster } from 'sonner'

import { PlatformLayout } from '@/components/layout/platform-layout'
import { ProtectedRoute } from '@/components/layout/protected-route'
import { RealnameGate } from '@/features/verification/realname-gate'
import { useTenantContext } from '@/features/tenant/tenant-context'
import { isMainAccountWorkspace } from '@/features/tenant/tenant-utils'
import { lazyWithChunkReload } from '@/utils/chunk-reload'
import { trackPageView } from '@/lib/analytics'

// Auth pages
import { LoginPage } from '@/features/auth/pages/login'
import { SsoAuthorizePage } from '@/features/auth/pages/sso-authorize'
import { RegisterPage } from '@/features/auth/pages/register'
import { AuthCallbackPage } from '@/features/auth/pages/auth-callback'
import { LogtoCallbackPage } from '@/features/auth/pages/logto-callback'
import { VerificationPage } from '@/features/verification/pages/verification'

// Payment callback pages
import { PaymentSuccessPage } from '@/pages/payment/success'
import { PaymentCancelPage } from '@/pages/payment/cancel'

// 404
import { NotFoundPage } from '@/pages/not-found'

// Platform pages (lazy loaded)
const ApiKeysPage = lazyWithChunkReload(() => import('@/features/settings/pages/api-keys'))
const AccountPage = lazyWithChunkReload(() => import('@/features/account/pages/account'))
const CreditsPage = lazyWithChunkReload(() => import('@/features/billing/pages/credits'))
const CreditDetailsPage = lazyWithChunkReload(() => import('@/features/billing/pages/credit-details'))
const SubscriptionPage = lazyWithChunkReload(() => import('@/features/subscription/pages/subscription'))
const RaytoneBenefitsPage = lazyWithChunkReload(() => import('@/features/subscription/pages/raytone-benefits'))
const VendorMarketPage = lazyWithChunkReload(() => import('@/features/subscription/pages/vendor-market'))
const VendorPurchasedPage = lazyWithChunkReload(() => import('@/features/subscription/pages/vendor-purchased'))
const TokenPlanBillingPage = lazyWithChunkReload(() => import('@/features/subscription/pages/billing'))
const TokenPlanInvoicesPage = lazyWithChunkReload(() => import('@/features/subscription/pages/invoices'))
const UsagePage = lazyWithChunkReload(() => import('@/features/dashboard/pages/usage'))
const WorkspaceSettingsPage = lazyWithChunkReload(() => import('@/features/settings/pages/settings'))
const MembersPage = lazyWithChunkReload(() => import('@/features/settings/pages/members'))
const ReferralPage = lazyWithChunkReload(() => import('@/features/settings/pages/referral'))
const BillingPage = lazyWithChunkReload(() => import('@/features/billing/pages/billing'))
const ModelsPage = lazyWithChunkReload(() => import('@/features/models/pages/models'))
const ModelDetailPage = lazyWithChunkReload(() => import('@/features/models/pages/model-detail'))
const ActivityPage = lazyWithChunkReload(() => import('@/features/activity/pages/activity'))
const DocsPage = lazyWithChunkReload(() => import('@/features/docs/pages/docs'))
const InvoicesPage = lazyWithChunkReload(() => import('@/features/invoices/pages/invoices'))

export function App() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">加载中...</div>}>
      <AnalyticsRouteTracker />
      <Toaster
        className="raytone-toaster"
        position="top-center"
        duration={3600}
        gap={10}
        offset={24}
        visibleToasts={3}
        toastOptions={{
          className: "raytone-toast",
        }}
      />
      <Routes>
        {/* Auth */}
        <Route path="/" element={<LoginPage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/sso/authorize" element={<SsoAuthorizePage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/auth-callback" element={<AuthCallbackPage />} />
        <Route path="/auth-callback/logto" element={<LogtoCallbackPage />} />

        {/* Payment callbacks (Stripe redirect) */}
        <Route path="/payment/success" element={<PaymentSuccessPage />} />
        <Route path="/payment/cancel" element={<PaymentCancelPage />} />

        {/* Public platform pages */}
        <Route element={<PlatformLayout />}>
          <Route path="/models" element={<ModelsPage />} />
          <Route path="/models/:modelName" element={<ModelDetailPage />} />
          <Route path="/docs" element={<Navigate to="/docs/overview" replace />} />
          <Route path="/docs/:slug" element={<DocsPage />} />
          <Route path="/pricing-models" element={<Navigate to="/models" replace />} />
        </Route>

        {/* Platform (protected) */}
        <Route element={<ProtectedRoute />}>
          <Route element={<PlatformLayout />}>
            <Route path="/console" element={<Navigate to="/api-keys?create=1" replace />} />
            <Route path="/account" element={<AccountPage />} />
            <Route path="/profile" element={<Navigate to="/account" replace />} />
            {/* 实名认证：容器内 console 页（带顶栏 + 侧栏），由 banner/gate/账号页/购买硬拦引导进入 */}
            <Route path="/verification" element={<VerificationPage />} />
            <Route
              path="/api-keys"
              element={
                <RealnameGate>
                  <ApiKeysPage />
                </RealnameGate>
              }
            />
            <Route
              path="/credits"
              element={
                <MainAccountWorkspaceOnly>
                  <CreditsPage />
                </MainAccountWorkspaceOnly>
              }
            />
            <Route path="/activity" element={<ActivityPage />} />
            {/* 旧路由（兼容老链接 + 旧 deep link） */}
            <Route path="/usage" element={<Navigate to="/activity" replace />} />
            <Route path="/logs" element={<Navigate to="/activity" replace />} />
            {/* 保留可访问，只是不在侧栏 */}
            <Route path="/usage-old" element={<UsagePage />} />
            <Route path="/logs-old" element={<Navigate to="/activity" replace />} />
            <Route
              path="/credits-detail"
              element={
                <MainAccountWorkspaceOnly>
                  <CreditDetailsPage />
                </MainAccountWorkspaceOnly>
              }
            />
            <Route
              path="/invoices"
              element={
                <MainAccountWorkspaceOnly>
                  <InvoicesPage />
                </MainAccountWorkspaceOnly>
              }
            />
            <Route
              path="/workspace"
              element={
                <MainAccountWorkspaceOnly>
                  <WorkspaceSettingsPage />
                </MainAccountWorkspaceOnly>
              }
            />
            <Route
              path="/settings"
              element={
                <MainAccountWorkspaceOnly>
                  <Navigate to="/workspace" replace />
                </MainAccountWorkspaceOnly>
              }
            />
            <Route path="/members" element={<MembersPage />} />
            <Route path="/referral" element={<ReferralPage />} />
            <Route path="/announcements" element={<Navigate to="/activity" replace />} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/subscription" element={<Navigate to="/subscription/raytone/quota" replace />} />
            <Route path="/subscription/self-operated" element={<Navigate to="/subscription/raytone/quota" replace />} />
            <Route path="/subscription/resale" element={<Navigate to="/subscription/vendor/market" replace />} />
            <Route path="/subscription/raytone/quota" element={<SubscriptionPage />} />
            <Route path="/subscription/raytone/benefits" element={<RaytoneBenefitsPage />} />
            <Route path="/subscription/vendor/market" element={<VendorMarketPage />} />
            <Route path="/subscription/vendor/purchased" element={<VendorPurchasedPage />} />
            <Route path="/subscription/billing" element={<TokenPlanBillingPage />} />
            <Route path="/subscription/invoices" element={<TokenPlanInvoicesPage />} />
            <Route path="/dashboard" element={<Navigate to="/activity" replace />} />
            <Route path="/chat" element={<Navigate to="/activity" replace />} />
          </Route>
        </Route>

        {/* 404 */}
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  )
}

function AnalyticsRouteTracker() {
  const location = useLocation()
  const { i18n } = useTranslation()
  const pageLanguage = i18n.resolvedLanguage || i18n.language

  useEffect(() => {
    trackPageView(pageLanguage)
  }, [location.pathname, pageLanguage])

  return null
}

function MainAccountWorkspaceOnly({ children }: { children: ReactNode }) {
  const { currentTenant, tenants, loading } = useTenantContext()

  if (loading) {
    return <div className="api-route-loading" aria-hidden />
  }

  if (!isMainAccountWorkspace(currentTenant, tenants)) {
    return <Navigate to="/activity" replace />
  }

  return <>{children}</>
}
