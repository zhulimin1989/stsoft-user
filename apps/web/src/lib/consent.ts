const SHARED_CONSENT_COOKIE = 'raytone_consent';
const CONSENT_POLICY_VERSION = '2';

export interface SharedConsentState {
  analytics: boolean;
  marketing: boolean;
}

export function readSharedConsent(): SharedConsentState | null {
  if (typeof document === 'undefined') return null;
  const raw = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${SHARED_CONSENT_COOKIE}=`))
    ?.slice(SHARED_CONSENT_COOKIE.length + 1);
  if (!raw) return null;

  const match = decodeURIComponent(raw).match(/^v([^:]+):([01]{4}):/);
  if (!match || match[1] !== CONSENT_POLICY_VERSION) return null;
  return {
    analytics: match[2][2] === '1',
    marketing: match[2][3] === '1',
  };
}

export function hasAnalyticsConsent(): boolean {
  return readSharedConsent()?.analytics === true;
}
