import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CONSENT_COOKIE = 'raytone_consent';

function clearConsent(): void {
  document.cookie = `${CONSENT_COOKIE}=; Path=/; Max-Age=0`;
}

function grantConsent(): void {
  const value = encodeURIComponent('v2:1111:2026-07-23T00:00:00.000Z');
  document.cookie = `${CONSENT_COOKIE}=${value}; Path=/`;
}

describe('platform analytics', () => {
  beforeEach(() => {
    vi.resetModules();
    clearConsent();
    window.history.replaceState({}, '', '/');
    document.getElementById('raytone-gtm')?.remove();
    delete window.dataLayer;
    delete window.__raytonePlatformAnalyticsState;
  });

  afterEach(() => {
    clearConsent();
    document.getElementById('raytone-gtm')?.remove();
    delete window.dataLayer;
    delete window.__raytonePlatformAnalyticsState;
  });

  it('keeps GTM unloaded while analytics consent is denied', async () => {
    const { initializeAnalytics, trackPageView } = await import('../analytics');

    initializeAnalytics();
    trackPageView('en');

    expect(document.getElementById('raytone-gtm')).toBeNull();
    expect(window.__raytonePlatformAnalyticsState).toEqual({
      consent: 'denied',
      gtmConfigured: true,
      gtmLoaded: false,
    });
    expect(window.dataLayer).toContainEqual([
      'consent',
      'default',
      {
        analytics_storage: 'denied',
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
      },
    ]);
  });

  it('loads the shared GTM container and emits a query-free page view after consent', async () => {
    grantConsent();
    window.history.replaceState(
      {},
      '',
      '/register?code=secret&utm_source=landing',
    );
    const { initializeAnalytics, trackPageView } = await import('../analytics');

    initializeAnalytics();
    trackPageView('en');

    expect(document.getElementById('raytone-gtm')?.getAttribute('src')).toBe(
      'https://www.googletagmanager.com/gtm.js?id=GTM-TMRWS96V',
    );
    expect(window.__raytonePlatformAnalyticsState).toEqual({
      consent: 'granted',
      gtmConfigured: true,
      gtmLoaded: true,
    });
    const pageView = window.dataLayer?.find(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        (item as Record<string, unknown>).event === 'page_view',
    ) as Record<string, unknown>;
    expect(pageView).toMatchObject({
      page_path: '/register',
      page_type: 'sign_up',
      site_area: 'platform',
    });
    expect(pageView.page_location).toBe(`${window.location.origin}/register`);
  });

  it('tracks SPA route changes once without exposing URL query parameters', async () => {
    grantConsent();
    const { initializeAnalytics, trackPageView } = await import('../analytics');
    initializeAnalytics();
    trackPageView('en');

    window.history.pushState({}, '', '/docs/overview?token=secret');
    trackPageView('en');
    trackPageView('en');

    const pageViews = window.dataLayer?.filter(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        (item as Record<string, unknown>).event === 'page_view',
    ) as Array<Record<string, unknown>>;
    expect(pageViews).toHaveLength(2);
    expect(pageViews[1]).toMatchObject({
      page_location: `${window.location.origin}/docs/overview`,
      page_path: '/docs/overview',
      page_type: 'docs',
    });
    expect(JSON.stringify(pageViews[1])).not.toContain('secret');
  });
});
