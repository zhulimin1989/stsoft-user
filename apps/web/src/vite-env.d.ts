/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_AUTH0_DOMAIN?: string;
  readonly VITE_AUTH0_CLIENT_ID?: string;
  readonly VITE_AUTH0_DB_CONNECTION?: string;
  readonly VITE_LOGTO_APP_HOST?: string;
  readonly VITE_LOGTO_APP_ID?: string;
  readonly VITE_LOGTO_WECHAT_CONNECTOR_ID?: string;
  readonly VITE_AUTH_PROVIDER?: string;
  readonly VITE_PLATFORM_CURRENCY?: string;
  readonly VITE_BILLING_CURRENCY?: string;
  readonly VITE_CURRENCY?: string;
  readonly VITE_PLATFORM_DEFAULT_LANGUAGE?: string;
  readonly VITE_DEFAULT_LANGUAGE?: string;
  readonly VITE_GATEWAY_BASE_URL?: string;
  readonly VITE_GTM_ID?: string;
}
