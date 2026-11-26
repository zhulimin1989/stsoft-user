import { beforeEach, describe, expect, it, vi } from 'vitest';
const { oauth } = vi.hoisted(() => ({ oauth: { logtoAppHost: 'https://auth.test.example', logtoAppId: 'test-app', logtoWechatConnectorId: 'wechat-connector' } }));
vi.mock('../auth-config', () => ({ getAuthConfig: () => ({ oauth }) }));
import { getLogtoLoginUrl } from '../oidc';
describe('Logto authorization URL', () => {
  beforeEach(() => sessionStorage.clear());
  it('uses the Logto application and social connector with state', () => {
    const url = new URL(getLogtoLoginUrl('https://portal.test.example/auth-callback/logto', '/workspace', true));
    expect(url.origin).toBe('https://auth.test.example');
    expect(url.pathname).toBe('/oidc/auth');
    expect(url.searchParams.get('client_id')).toBe('test-app');
    expect(url.searchParams.get('direct_sign_in')).toBe('social:wechat-connector');
    expect(url.searchParams.get('scope')).toBe('openid profile email phone');
    const stored = JSON.parse(sessionStorage.getItem('logto_login_state')!);
    expect(url.searchParams.get('state')).toBe(stored.state);
    expect(stored.redirect).toBe('/workspace');
  });
});
