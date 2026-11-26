import { test, expect } from '@playwright/test';

/**
 * Auth end-to-end: register → login → me → logout.
 *
 * Hits the real API over HTTP with a fresh DB (CI provisioning spins pg + redis
 * and runs prisma migrate deploy before this runs). Verifies that cookies,
 * JWT issuance, and the /user/profile endpoint all wire together correctly —
 * the kind of bug that unit tests with mocked prisma can miss.
 *
 * Rate-limit isolation: AuthController.register 限流 3 次/分钟/IP。
 * 多个 e2e 用例都打同一 localhost IP 会互相挤掉(测试间打 4+ 次就 429)。
 * 解决:每个测试用唯一 X-Forwarded-For + Origin(API trustProxy:true 下
 * fastify req.ip 读 X-Forwarded-For),把限流分到独立 IP 桶。
 */

const uniqueEmail = () => `e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}@e2e.test`;

// 给每个测试用例一个唯一 IP,避免 register 限流(3 次/分钟/IP)互相影响
function uniqueIp(): string {
  // 10.x.y.z 私网段,避免与 RiskList 黑名单或真实公网 IP 冲突
  const a = Math.floor(Math.random() * 200) + 10;
  const b = Math.floor(Math.random() * 254) + 1;
  const c = Math.floor(Math.random() * 254) + 1;
  return `10.${a}.${b}.${c}`;
}

function ipHeaders(ip: string): Record<string, string> {
  return { 'x-forwarded-for': ip };
}

test.describe('Auth journey', () => {
  test('register → login → /me → logout', async ({ request }) => {
    const email = uniqueEmail();
    const password = 'E2eTest123!_strong';
    const headers = ipHeaders(uniqueIp());

    // 1. Register
    const reg = await request.post('/api/auth/register', {
      data: { email, password },
      headers,
    });
    // 201 (created) or 200 depending on controller — accept either success shape
    expect([200, 201]).toContain(reg.status());
    const regBody = await reg.json();
    expect(regBody.code).toBe(0);

    // 2. Login — should set access_token cookie
    const login = await request.post('/api/auth/login', {
      data: { email, password },
      headers,
    });
    expect(login.status()).toBe(200);
    const loginBody = await login.json();
    expect(loginBody.code).toBe(0);

    // Verify cookie was issued. Playwright stores cookies in the shared context.
    const cookies = (await request.storageState()).cookies;
    const access = cookies.find((c) => c.name === 'access_token');
    expect(access?.value).toBeTruthy();

    // 3. /me uses the cookie automatically
    const me = await request.get('/api/user/profile', { headers });
    expect(me.status()).toBe(200);
    const meBody = await me.json();
    expect(meBody.code).toBe(0);
    expect(meBody.data.email).toBe(email);

    // 4. Logout clears the cookie
    const logout = await request.post('/api/auth/logout', { headers });
    expect([200, 204]).toContain(logout.status());

    // 5. /me after logout should be 401
    const meAfter = await request.get('/api/user/profile', { headers });
    expect(meAfter.status()).toBe(401);
  });

  test('login with wrong password returns 401', async ({ request }) => {
    const email = uniqueEmail();
    const headers = ipHeaders(uniqueIp());
    await request.post('/api/auth/register', {
      data: { email, password: 'E2eTest123!_strong' },
      headers,
    });

    const bad = await request.post('/api/auth/login', {
      data: { email, password: 'wrong-password' },
      headers,
    });
    expect(bad.status()).toBe(401);
  });

  test('register same email twice returns conflict', async ({ request }) => {
    const email = uniqueEmail();
    const password = 'E2eTest123!_strong';
    const headers = ipHeaders(uniqueIp());

    const first = await request.post('/api/auth/register', {
      data: { email, password },
      headers,
    });
    expect([200, 201]).toContain(first.status());

    const second = await request.post('/api/auth/register', {
      data: { email, password },
      headers,
    });
    expect([400, 409]).toContain(second.status());
  });
});
