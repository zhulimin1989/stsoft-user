// Sentry first — install global handlers before React mounts.
import { initSentry } from '@/lib/sentry'
import { initializeAnalytics } from '@/lib/analytics'
import { captureAttributionFromLocation } from '@/lib/attribution'
import { cleanupRetiredClientStorage } from '@/lib/retired-client-storage'
import { installChunkReloadHandlers } from '@/utils/chunk-reload'
initSentry()
initializeAnalytics()
installChunkReloadHandlers()
captureAttributionFromLocation()
cleanupRetiredClientStorage()

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from '@/hooks/use-auth'
import { ErrorBoundary } from '@/components/error-boundary'
import { applyPlatformMetadata, loadAuthConfig, getAuthConfig, platformBrandName } from '@/features/auth/auth-config'
import { App } from '@/app'
import i18n, { changeAppLanguage } from './i18n'
import './globals.css'
import './styles/raytone-api-platform.css'
import './styles/raytone-docs.css'

// 渲染前拉取 admin 下发的登录身份源配置。生产环境重试失败后保持 fail-closed，
// 不挂载登录路由，保证绝不会因构建期兜底渲染出另一个区域的身份源。
async function bootstrap() {
  const configResult = await loadAuthConfig()
  if (!configResult.ok) {
    const root = createRoot(document.getElementById('root')!)
    root.render(<AuthConfigLoadError message={configResult.message} />)
    return
  }
  // 品牌名按部署区域注入 i18next 全局插值变量:国内=睿动、海外=Raytone。
  // 必须在 config 就绪后、render 前设置,此时 region 已可靠,保证首屏即正确、无闪烁。
  await i18n.init({
    interpolation: { escapeValue: false, defaultVariables: { brand: platformBrandName() } },
  })
  applyPlatformMetadata()
  // 未登录时使用 Admin 下发的部署默认语言；登录后 AuthProvider
  // 会再使用账户 preferredLanguage 覆盖。旧的本机手动标记不再参与决策。
  localStorage.removeItem('langManual')
  await changeAppLanguage(getAuthConfig().locale)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter basename={import.meta.env.BASE_URL}>
        <ErrorBoundary>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </StrictMode>
  )
}

function AuthConfigLoadError({ message }: { message: string }) {
  const isChinese = navigator.language.toLowerCase().startsWith('zh')
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-6 text-[#0E2A47]">
      <section className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-[#0E2A47]/10">
        <h1 className="text-xl font-semibold">
          {isChinese ? '登录服务暂时不可用' : 'Sign-in is temporarily unavailable'}
        </h1>
        <p className="mt-3 text-sm text-[#0E2A47]/65">{message}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-6 rounded-lg bg-[#0E2A47] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#19295B]"
        >
          {isChinese ? '重新加载' : 'Retry'}
        </button>
      </section>
    </main>
  )
}

void bootstrap()
