import { readSharedConsent } from '@/lib/consent';

type AnalyticsValue = string | number | boolean;
type AnalyticsParams = Record<string, AnalyticsValue | undefined>;

declare global {
  interface Window {
    dataLayer?: unknown[];
    __raytonePlatformAnalyticsState?: {
      consent: 'granted' | 'denied';
      gtmConfigured: boolean;
      gtmLoaded: boolean;
    };
  }
}

const GTM_ID = import.meta.env.VITE_GTM_ID?.trim() || 'GTM-TMRWS96V';
const GTM_PATTERN = /^GTM-[A-Z0-9]+$/;
const GTM_SCRIPT_ID = 'raytone-gtm';

let initialized = false;
let gtmLoaded = false;
let lastAnalyticsConsent: boolean | null = null;
let lastMarketingConsent: boolean | null = null;
let lastPageKey = '';
let pendingPageLanguage: string | undefined;

function dataLayer(): unknown[] {
  window.dataLayer = window.dataLayer ?? [];
  return window.dataLayer;
}

function push(value: unknown): void {
  dataLayer().push(value);
}

function gtagCommand(...args: unknown[]): void {
  dataLayer().push(args);
}

function updateGoogleConsent(
  mode: 'default' | 'update',
  analyticsGranted: boolean,
  marketingGranted: boolean,
): void {
  gtagCommand('consent', mode, {
    analytics_storage: analyticsGranted ? 'granted' : 'denied',
    ad_storage: marketingGranted ? 'granted' : 'denied',
    ad_user_data: marketingGranted ? 'granted' : 'denied',
    ad_personalization: marketingGranted ? 'granted' : 'denied',
  });
}

function updateDiagnostics(): void {
  window.__raytonePlatformAnalyticsState = {
    consent: readSharedConsent()?.analytics ? 'granted' : 'denied',
    gtmConfigured: Boolean(GTM_ID && GTM_PATTERN.test(GTM_ID)),
    gtmLoaded,
  };
}

function loadGtm(): void {
  const existing = document.getElementById(GTM_SCRIPT_ID);
  if (existing) {
    gtmLoaded = true;
    updateDiagnostics();
    return;
  }
  if (gtmLoaded || !GTM_ID || !GTM_PATTERN.test(GTM_ID)) {
    updateDiagnostics();
    return;
  }

  push({
    'gtm.start': Date.now(),
    event: 'gtm.js',
    raytone_site_area: 'platform',
  });
  const script = document.createElement('script');
  script.id = GTM_SCRIPT_ID;
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(GTM_ID)}`;
  document.head.appendChild(script);
  gtmLoaded = true;
  updateDiagnostics();
}

function expireAnalyticsCookies(): void {
  const names = document.cookie
    .split(';')
    .map((item) => item.trim().split('=')[0])
    .filter((name) => name === '_ga' || name.startsWith('_ga_'));
  for (const name of names) {
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
    if (window.location.hostname === 'raytone.ai' || window.location.hostname.endsWith('.raytone.ai')) {
      document.cookie = `${name}=; Path=/; Domain=.raytone.ai; Max-Age=0; SameSite=Lax`;
    }
  }
}

function pageType(pathname: string): string {
  if (pathname.startsWith('/docs')) return 'docs';
  if (pathname === '/register') return 'sign_up';
  if (pathname === '/' || pathname === '/login') return 'login';
  if (pathname.startsWith('/auth-callback')) return 'auth_callback';
  return 'platform';
}

export function trackEvent(eventName: string, params: AnalyticsParams = {}): void {
  if (!readSharedConsent()?.analytics) return;
  const cleanParams = Object.fromEntries(
    Object.entries(params).filter((entry): entry is [string, AnalyticsValue] => entry[1] !== undefined),
  );
  push({ event: eventName, ...cleanParams });
}

export function trackPageView(pageLanguage?: string): void {
  const pathname = window.location.pathname || '/';
  const language = pageLanguage || document.documentElement.lang || navigator.language;
  pendingPageLanguage = language;
  const pageKey = `${pathname}:${language}`;
  if (lastPageKey === pageKey || !readSharedConsent()?.analytics) return;
  lastPageKey = pageKey;
  trackEvent('page_view', {
    page_title: document.title,
    page_location: `${window.location.origin}${pathname}`,
    page_path: pathname,
    page_language: language,
    page_type: pageType(pathname),
    site_area: 'platform',
  });
}

function applyConsent(force = false): void {
  const consent = readSharedConsent();
  const analyticsGranted = consent?.analytics === true;
  const marketingGranted = consent?.marketing === true;
  const unchanged =
    analyticsGranted === lastAnalyticsConsent &&
    marketingGranted === lastMarketingConsent;

  if (!force && unchanged) {
    updateDiagnostics();
    return;
  }

  updateGoogleConsent('update', analyticsGranted, marketingGranted);
  push({
    event: 'raytone_consent_update',
    analytics_storage: analyticsGranted ? 'granted' : 'denied',
    ad_storage: marketingGranted ? 'granted' : 'denied',
    ad_user_data: marketingGranted ? 'granted' : 'denied',
    ad_personalization: marketingGranted ? 'granted' : 'denied',
    site_area: 'platform',
  });

  lastAnalyticsConsent = analyticsGranted;
  lastMarketingConsent = marketingGranted;
  if (analyticsGranted) {
    loadGtm();
    if (pendingPageLanguage) trackPageView(pendingPageLanguage);
  } else {
    expireAnalyticsCookies();
  }
  updateDiagnostics();
}

export function initializeAnalytics(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  updateGoogleConsent('default', false, false);
  applyConsent(true);
  window.addEventListener('focus', () => applyConsent());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') applyConsent();
  });
  updateDiagnostics();
}
