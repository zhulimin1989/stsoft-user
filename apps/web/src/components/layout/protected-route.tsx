import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'

/**
 * 仅校验登录态。实名认证不在此前置拦截——登录后可正常浏览控制台，
 * 未实名的引导分三层：RealnameBanner 全站软提示、RealnameGate 拦功能页
 * （例如 API Keys）、后端 REALNAME_REQUIRED 硬拦购买。
 */
export function ProtectedRoute() {
  const { user, loading } = useAuth()
  const location = useLocation()

  if (loading) {
    return <div className="flex h-screen items-center justify-center">Loading...</div>
  }
  if (!user) {
    const redirect = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to={`/login?redirect=${encodeURIComponent(redirect)}`} replace />
  }
  return <Outlet />
}
