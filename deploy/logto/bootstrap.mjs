#!/usr/bin/env node
/**
 * Configure the local Logto tenant for codesphere-user:
 *   - M2M token against the default tenant Management API
 *   - Traditional web app for the user portal BFF
 *   - Phone + password + SMS sign-in experience
 *   - HTTP SMS connector pointing at the local inbox
 *
 * Safe to re-run. Writes deploy/logto/.env.generated
 */
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const endpoint = process.env.LOGTO_ENDPOINT || 'http://localhost:3001';
const adminEndpoint = process.env.LOGTO_ADMIN_ENDPOINT || 'http://localhost:3002';
const m2mId = process.env.LOGTO_M2M_APP_ID || 'm-default';
const m2mSecret = process.env.LOGTO_M2M_APP_SECRET;
if (!m2mSecret) throw new Error('LOGTO_M2M_APP_SECRET is required');
const resource = process.env.LOGTO_MANAGEMENT_RESOURCE || 'https://default.logto.app/api';
const smsEndpoint = process.env.LOGTO_SMS_HTTP_ENDPOINT || 'http://host.docker.internal:8899/send';
const smsAuth = process.env.LOGTO_SMS_DEV_TOKEN || 'Bearer spike-shared-secret';
const appName = process.env.LOGTO_APP_NAME || 'codesphere-user';
const redirectUri = process.env.LOGTO_REDIRECT_URI || 'http://localhost:5173/auth-callback/logto';

async function readJson(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

async function token() {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    resource,
    scope: 'all',
  });
  const res = await fetch(process.env.LOGTO_MANAGEMENT_TOKEN_ENDPOINT || `${endpoint}/oidc/token`, {
    signal: AbortSignal.timeout(15_000),
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${m2mId}:${m2mSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const json = await readJson(res);
  if (!res.ok || !json?.access_token) {
    throw new Error(`M2M token failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return json.access_token;
}

async function api(accessToken, method, path, body) {
  const res = await fetch(`${endpoint}/api${path}`, {
    signal: AbortSignal.timeout(15_000),
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await readJson(res);
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status})`);
  }
  return json;
}

/** 重跑时先同步应用注册，再输出同一套 BFF 配置。导出供离线回归测试。 */
export async function reconcileApplication(accessToken) {
  const apps = (await api(accessToken, 'GET', '/applications')) ?? [];
  let app = Array.isArray(apps) ? apps.find((item) => item.name === appName) : null;
  if (!app) {
    app = await api(accessToken, 'POST', '/applications', {
      name: appName,
      description: 'codesphere-user BFF (domestic Logto IdP)',
      type: 'Traditional',
      oidcClientMetadata: {
        redirectUris: [
          redirectUri,
        ],
        postLogoutRedirectUris: [new URL(redirectUri).origin],
      },
    });
    console.log(`created application ${app.id}`);
  } else {
    app = await api(accessToken, 'PATCH', `/applications/${app.id}`, {
      oidcClientMetadata: {
        ...app.oidcClientMetadata,
        redirectUris: [redirectUri],
        postLogoutRedirectUris: [new URL(redirectUri).origin],
      },
    });
    console.log(`updated application ${app.id}`);
  }
  {
    const secrets = await api(accessToken, 'GET', `/applications/${app.id}/secrets`);
    const active = Array.isArray(secrets)
      ? secrets.find((item) => item.value && !item.expiresAt)
      : null;
    if (active?.value) app.secret = active.value;
  }

  return app;
}

async function main() {
  const accessToken = await token();
  const app = await reconcileApplication(accessToken);

  const connectors = (await api(accessToken, 'GET', '/connectors')) ?? [];
  const factories = (await api(accessToken, 'GET', '/connector-factories')) ?? [];
  if (process.env.LOGTO_SMTP_CONFIG_FILE) {
    const { readFileSync } = await import('node:fs');
    const config = JSON.parse(readFileSync(process.env.LOGTO_SMTP_CONFIG_FILE, 'utf8'));
    config.templates = ['Register', 'SignIn', 'ForgotPassword', 'Generic'].map((usageType) => ({
      usageType, contentType: 'text/plain', subject: 'Raytone verification code',
      content: 'Your Raytone verification code is {{code}}. If you did not request it, please ignore this message.',
    }));
    const factory = factories.find((item) => item.id === 'simple-mail-transfer-protocol' || item.id === 'smtp');
    if (!factory) throw new Error('SMTP connector factory is missing');
    const existing = connectors.find((item) => item.connectorId === factory.id);
    if (existing) await api(accessToken, 'PATCH', `/connectors/${existing.id}`, { config });
    else await api(accessToken, 'POST', '/connectors', { connectorId: factory.id, config });
    console.log('configured SMTP connector');
  }
  const configureLocalSms = process.env.LOGTO_LOCAL_SMS === 'true';
  if (configureLocalSms) {
    const factory = factories.find((item) => item.id === 'http-sms');
    if (!factory) throw new Error('HTTP SMS connector factory is missing');
    const existing = connectors.find((item) => item.connectorId === factory.id);
    const config = { endpoint: smsEndpoint, authorization: smsAuth };
    if (existing) await api(accessToken, 'PATCH', `/connectors/${existing.id}`, { config });
    else await api(accessToken, 'POST', '/connectors', { connectorId: factory.id, config });
  }

  await api(accessToken, 'PATCH', '/sign-in-exp', {
    signInMode: 'SignInAndRegister',
    signUp: {
      identifiers: configureLocalSms ? ['phone'] : ['email'],
      password: true,
      verify: true,
    },
    signIn: {
      methods: configureLocalSms
        ? [{ identifier: 'phone', password: true, verificationCode: true, isPasswordPrimary: false }]
        : [{ identifier: 'email', password: true, verificationCode: true, isPasswordPrimary: false }],
    },
    forgotPasswordMethods: configureLocalSms ? ['PhoneVerificationCode'] : ['EmailVerificationCode'],
    passwordPolicy: {
      length: { min: 8, max: 64 },
      characterTypes: { min: 2 },
    },
  });
  console.log('updated sign-in experience');

  const generated = [
    `# Generated by deploy/logto/bootstrap.mjs for ${process.env.LOGTO_TARGET_ENV || 'local'}`,
    `LOGTO_ENDPOINT=${process.env.LOGTO_PUBLIC_ENDPOINT || endpoint}`,
    `LOGTO_ADMIN_ENDPOINT=${process.env.LOGTO_SERVICE_ADMIN_ENDPOINT || adminEndpoint}`,
    `LOGTO_MANAGEMENT_RESOURCE=${resource}`,
    `LOGTO_M2M_APP_ID=${m2mId}`,
    `LOGTO_M2M_APP_SECRET=${m2mSecret}`,
    `LOGTO_APP_ID=${app.id}`,
    `LOGTO_APP_SECRET=${app.secret ?? ''}`,
    `LOGTO_REDIRECT_URI=${redirectUri}`,
    `LOGTO_SMS_ENABLED=${configureLocalSms}`,
    ...(process.env.LOGTO_INTERNAL_ENDPOINT ? [`LOGTO_INTERNAL_ENDPOINT=${process.env.LOGTO_INTERNAL_ENDPOINT}`] : []),
    '',
  ].join('\n');
  const out = process.env.LOGTO_ENV_OUTPUT_FILE || join(dir, '.env.generated');
  writeFileSync(out, generated, { mode: 0o600 });
  console.log(`wrote ${out}`);
  console.log('\nAdd these to apps/api/.env:\n');
  console.log('PLATFORM_REGION=domestic');
  console.log('Credentials saved to the generated env file; values are not logged.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
