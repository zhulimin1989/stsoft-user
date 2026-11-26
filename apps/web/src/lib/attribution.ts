import { resolveApiBase } from '@/lib/api-base';
import { hasAnalyticsConsent } from '@/lib/consent';

const STORAGE_KEY = 'ruidong_attribution';
const DEVICE_KEY = 'ruidong_device_id';
const ATTRIBUTION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AttributionPayload {
  referralCode?: string;
  deviceId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  landingUrl?: string;
  capturedAt?: string;
  referrer?: string;
  analyticsConsent?: boolean;
  analyticsClientId?: string;
}

type StoredAttribution = AttributionPayload & {
  expiresAt: number;
};

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStored(): StoredAttribution | null {
  const storage = safeStorage();
  if (!storage) return null;
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredAttribution;
    if (!parsed.expiresAt || Date.now() > parsed.expiresAt) {
      storage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    storage.removeItem(STORAGE_KEY);
    return null;
  }
}

function randomDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

function getDeviceId(): string | undefined {
  const storage = safeStorage();
  if (!storage) return undefined;
  const existing = storage.getItem(DEVICE_KEY);
  if (existing) return existing;
  const created = randomDeviceId();
  storage.setItem(DEVICE_KEY, created);
  return created;
}

function value(params: URLSearchParams, key: string): string | undefined {
  const raw = params.get(key)?.trim();
  return raw || undefined;
}

function analyticsClientId(): string | undefined {
  if (!hasAnalyticsConsent()) return undefined;
  const raw = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith('_ga='))
    ?.slice(4);
  if (!raw) return undefined;
  const parts = decodeURIComponent(raw).split('.');
  if (parts.length < 4) return undefined;
  const clientId = parts.slice(-2).join('.');
  return /^\d+\.\d+$/.test(clientId) ? clientId : undefined;
}

export function captureAttributionFromLocation(): void {
  const storage = safeStorage();
  if (!storage) return;

  const params = new URLSearchParams(window.location.search);
  const referralCode = value(params, 'referralCode') ?? value(params, 'ref');
  const payload: AttributionPayload = {
    referralCode,
    utmSource: value(params, 'utm_source'),
    utmMedium: value(params, 'utm_medium'),
    utmCampaign: value(params, 'utm_campaign'),
    utmContent: value(params, 'utm_content'),
    utmTerm: value(params, 'utm_term'),
    landingUrl: window.location.href,
    capturedAt: new Date().toISOString(),
    // 访问来源:空字符串(直接访问)存 undefined,展示层渲染成 direct
    referrer: document.referrer || undefined,
  };

  const hasAttribution = Object.entries(payload).some(
    ([key, item]) =>
      key !== 'landingUrl' &&
      key !== 'capturedAt' &&
      key !== 'referrer' &&
      Boolean(item),
  );
  if (!hasAttribution) return;

  const stored = readStored();
  if (stored && !referralCode) return;

  storage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      ...payload,
      expiresAt: Date.now() + ATTRIBUTION_TTL_MS,
    }),
  );

  // 落地即上报点击(仅当本次 URL 带邀请码)。fire-and-forget,失败静默。
  if (referralCode) {
    sendClickBeacon(payload, getDeviceId());
  }
}

function sendClickBeacon(
  payload: AttributionPayload,
  deviceId: string | undefined,
): void {
  try {
    void fetch(`${resolveApiBase()}/auth/referral-click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        referralCode: payload.referralCode,
        deviceId,
        utmSource: payload.utmSource,
        utmMedium: payload.utmMedium,
        utmCampaign: payload.utmCampaign,
        utmContent: payload.utmContent,
        referrer: payload.referrer,
      }),
    }).catch(() => {});
  } catch {
    // 忽略:点击埋点绝不影响页面
  }
}

export function getStoredAttributionForRequest(): AttributionPayload {
  const stored = readStored();
  const consent = hasAnalyticsConsent();
  if (!stored) {
    return {
      deviceId: getDeviceId(),
      analyticsConsent: consent,
      analyticsClientId: consent ? analyticsClientId() : undefined,
    };
  }
  return {
    referralCode: stored.referralCode,
    deviceId: getDeviceId(),
    utmSource: stored.utmSource,
    utmMedium: stored.utmMedium,
    utmCampaign: stored.utmCampaign,
    utmContent: stored.utmContent,
    utmTerm: stored.utmTerm,
    landingUrl: stored.landingUrl,
    capturedAt: stored.capturedAt,
    referrer: stored.referrer,
    analyticsConsent: consent,
    analyticsClientId: consent ? analyticsClientId() : undefined,
  };
}
