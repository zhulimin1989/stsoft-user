import assert from 'node:assert/strict';
import { test } from 'node:test';

async function scenario(t, { existing = true, patchStatus = 200 } = {}) {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  Object.assign(process.env, {
    LOGTO_ENDPOINT: 'https://review-idp.invalid',
    LOGTO_M2M_APP_SECRET: 'test-secret',
    LOGTO_APP_NAME: 'codesphere-user',
    LOGTO_REDIRECT_URI: 'https://new-portal.invalid/auth-callback/logto',
  });
  const calls = [];
  const application = {
    id: 'existing-app', name: 'codesphere-user', type: 'Traditional',
    oidcClientMetadata: { redirectUris: ['https://old-portal.invalid/auth-callback/logto'], postLogoutRedirectUris: ['https://old-portal.invalid'], tokenEndpointAuthMethod: 'client_secret_post' },
  };
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
    if (url.endsWith('/applications') && options.method === 'GET') return Response.json(existing ? [application] : []);
    if (url.endsWith('/applications/existing-app') && options.method === 'PATCH') {
      return Response.json({ ...application, ...JSON.parse(options.body) }, { status: patchStatus });
    }
    if (url.endsWith('/applications') && options.method === 'POST') return Response.json({ ...application, ...JSON.parse(options.body) });
    if (url.endsWith('/secrets')) return Response.json([{ value: 'test-active-app-secret' }]);
    throw new Error(`Unexpected request: ${options.method} ${url}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
  });
  const { reconcileApplication } = await import(`./bootstrap.mjs?case=${Math.random()}`);
  return { run: () => reconcileApplication('test-token'), calls };
}

test('rerun updates both callback and logout URIs while preserving other client metadata', async (t) => {
  const { run, calls } = await scenario(t);
  const result = await run();
  assert.equal(result.id, 'existing-app');
  assert.equal(result.secret, 'test-active-app-secret');
  const patch = calls.find((call) => call.method === 'PATCH');
  assert.deepEqual(patch.body.oidcClientMetadata, {
    redirectUris: ['https://new-portal.invalid/auth-callback/logto'],
    postLogoutRedirectUris: ['https://new-portal.invalid'], tokenEndpointAuthMethod: 'client_secret_post',
  });
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0);
});

test('failed application reconciliation aborts before fetching credentials', async (t) => {
  const { run, calls } = await scenario(t, { patchStatus: 422 });
  await assert.rejects(run, /PATCH .* failed \(422\)/);
  assert.equal(calls.some((call) => call.url.endsWith('/secrets')), false);
});

test('first setup creates the application with the desired registered callback', async (t) => {
  const { run, calls } = await scenario(t, { existing: false });
  await run();
  const create = calls.find((call) => call.method === 'POST');
  assert.equal(create.body.type, 'Traditional');
  assert.deepEqual(create.body.oidcClientMetadata.redirectUris, ['https://new-portal.invalid/auth-callback/logto']);
  assert.equal(calls.some((call) => call.method === 'PATCH'), false);
});
