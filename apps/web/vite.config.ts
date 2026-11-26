import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import path from 'path'

// Sentry sourcemap upload runs only when SENTRY_AUTH_TOKEN is provided (CI).
const sentryPlugin = process.env.SENTRY_AUTH_TOKEN
  ? sentryVitePlugin({
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT ?? 'web',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      release: { name: process.env.GIT_COMMIT_SHA },
      sourcemaps: {
        filesToDeleteAfterUpload: ['./dist/**/*.map'],
      },
    })
  : null

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(sentryPlugin ? [sentryPlugin] : [])],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@ruidong/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/, /packages\/shared\/dist/],
    },
    // Required for Sentry to map minified stacks back to source.
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (/[\\/]node_modules[\\/](react|react-dom|react-router-dom)[\\/]/.test(id)) {
            return 'vendor'
          }
          if (/[\\/]node_modules[\\/](i18next|react-i18next)[\\/]/.test(id)) {
            return 'i18n'
          }
          if (/[\\/]node_modules[\\/](clsx|tailwind-merge|class-variance-authority)[\\/]/.test(id)) {
            return 'ui-utils'
          }
          if (/[\\/]node_modules[\\/](recharts|d3-|d3|victory-vendor)[\\/]/.test(id)) {
            return 'charts'
          }
          return undefined
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api/': {
        target: process.env.USER_API_PROXY_TARGET || 'http://localhost:3000',
        changeOrigin: true,
      },
      '/v1': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      // 发票 PDF 静态文件直连 billing :3010（不走 user-api facade，纯二进制）。
      '/storage/': {
        target: 'http://localhost:3010',
        changeOrigin: true,
      },
    },
  },
})
