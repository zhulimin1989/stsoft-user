import { isCsrfExemptPath } from './csrf-exempt-paths';

describe('isCsrfExemptPath', () => {
  it.each([
    '/api/payment/notify/stripe',
    '/api/payment/notify/wechat',
    '/api/payment/notify/alipay',
    '/api/payment/notify/stripe?x=1',
    '/api/internal/user/admin/users',
    '/api/internal/user/admin/api-keys/key-1',
  ])('allows signed callback and internal service path %s', (url) => {
    expect(isCsrfExemptPath(url)).toBe(true);
  });

  it.each([
    '/api/payment/notify',
    '/api/payment/notify/',
    '/api/payment/notify/wechat/extra',
    '/api/payment/notify-attacker/wechat',
    '/prefix/api/payment/notify/wechat',
  ])('does not allow broad payment callback match %s', (url) => {
    expect(isCsrfExemptPath(url)).toBe(false);
  });

  it.each([
    '/api/v1/tickets',
    '/api/v1/tickets/ticket-1/messages',
  ])('does not exempt browser state-changing route %s', (url) => {
    expect(isCsrfExemptPath(url)).toBe(false);
  });
});
