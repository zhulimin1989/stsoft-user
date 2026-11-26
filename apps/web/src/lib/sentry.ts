import * as Sentry from '@sentry/react'

/**
 * Web frontend Sentry bootstrap. Called once from main.tsx before React renders.
 *
 * Behavior mirrors apps/admin/src/lib/sentry.ts but uses a separate DSN so the
 * two SPAs land in distinct Sentry projects (different audiences, different
 * alert rules). Session replay is slightly more aggressive here — web is the
 * public-facing surface where replays help reproduce user-reported issues.
 */
export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return

  const env = import.meta.env.VITE_APP_ENV ?? import.meta.env.MODE ?? 'development'
  const isProd = env === 'production'

  Sentry.init({
    dsn,
    environment: env,
    release: import.meta.env.VITE_GIT_COMMIT_SHA,

    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration({
        maskAllText: false,
        maskAllInputs: true, // never replay form values
        blockAllMedia: false,
      }),
    ],

    tracesSampleRate: isProd ? 0.1 : 1.0,
    replaysSessionSampleRate: isProd ? 0.1 : 0,
    replaysOnErrorSampleRate: 1.0,

    initialScope: { tags: { app: 'web' } },

    ignoreErrors: [
      'ResizeObserver loop limit exceeded',
      'Non-Error promise rejection captured',
      'NetworkError when attempting to fetch resource.',
      'Failed to fetch',
    ],
  })
}

export const SentryErrorBoundary = Sentry.ErrorBoundary
export { Sentry }
