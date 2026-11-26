import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Auth0ManagementService } from './auth0-management.service';

// ─── helpers ────────────────────────────────────────────────────────────────

function makeFetchOk(body: unknown, status = 200, contentType = 'application/json') {
  return jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => contentType },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

// ─── factory ─────────────────────────────────────────────────────────────────

async function buildService(configOverrides: Record<string, string> = {}): Promise<Auth0ManagementService> {
  const defaults: Record<string, string> = {
    AUTH0_DOMAIN: 'test.auth0.com',
    AUTH0_CLIENT_ID: 'client-id',
    AUTH0_MANAGEMENT_CLIENT_ID: 'management-client-id',
    AUTH0_MANAGEMENT_CLIENT_SECRET: 'management-client-secret',
    AUTH0_AUDIENCE: 'https://test.auth0.com/api/v2/',
    AUTH0_DB_CONNECTION: 'Username-Password-Authentication',
    ...configOverrides,
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      Auth0ManagementService,
      {
        provide: ConfigService,
        useValue: {
          get: jest.fn((key: string) => defaults[key] ?? null),
        },
      },
    ],
  }).compile();

  return module.get<Auth0ManagementService>(Auth0ManagementService);
}

// ─── tests ────────────────────────────────────────────────────────────────────

describe('Auth0ManagementService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    // Reset any fetch mock set on global
    (global as Record<string, unknown>).fetch = undefined;
  });

  // ── isConfigured ──────────────────────────────────────────────────────────

  describe('isConfigured()', () => {
    it('returns true when domain + clientId + dbConnection are set', async () => {
      const service = await buildService();
      expect(service.isConfigured()).toBe(true);
    });

    it('returns false when domain is missing', async () => {
      const service = await buildService({ AUTH0_DOMAIN: '' });
      expect(service.isConfigured()).toBe(false);
    });

    it('returns false when clientId is missing', async () => {
      const service = await buildService({ AUTH0_CLIENT_ID: '' });
      expect(service.isConfigured()).toBe(false);
    });

    it('returns false when management credentials are missing', async () => {
      const service = await buildService({ AUTH0_MANAGEMENT_CLIENT_SECRET: '' });
      expect(service.isConfigured()).toBe(false);
    });
  });

  // ── getManagementToken (via inviteUser) ───────────────────────────────────

  describe('getManagementToken()', () => {
    it('fetches a fresh token and caches it', async () => {
      const service = await buildService();

      const tokenPayload = { access_token: 'mgmt-token-1', expires_in: 86400 };
      const userPayload = { user_id: 'auth0|xyz', email: 'invite@test.com' };
      const changePasswordResponse = { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => 'We just sent you an email' };

      let callCount = 0;
      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        callCount++;
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => tokenPayload, text: async () => JSON.stringify(tokenPayload) };
        }
        if ((url as string).includes('/api/v2/users')) {
          return { ok: true, status: 201, headers: { get: () => 'application/json' }, json: async () => userPayload, text: async () => JSON.stringify(userPayload) };
        }
        if ((url as string).includes('/dbconnections/change_password')) {
          return changePasswordResponse;
        }
        return { ok: true, status: 200, headers: { get: () => '' }, json: async () => ({}), text: async () => '' };
      }) as unknown as typeof fetch;

      await service.inviteUser({ email: 'invite@test.com' });

      // Token endpoint should have been called exactly once (not twice)
      const tokenCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        (url as string).includes('/oauth/token'),
      );
      expect(tokenCalls.length).toBe(1);
      expect(callCount).toBeGreaterThanOrEqual(2); // token + user create
      void callCount;
    });

    it('uses cached token on second inviteUser call', async () => {
      const service = await buildService();

      const tokenPayload = { access_token: 'cached-token', expires_in: 86400 };
      const userPayload = { user_id: 'auth0|abc', email: 'a@b.com' };

      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => tokenPayload, text: async () => '' };
        }
        if ((url as string).includes('/api/v2/users')) {
          return { ok: true, status: 201, headers: { get: () => 'application/json' }, json: async () => userPayload, text: async () => '' };
        }
        // change_password
        return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => 'ok', json: async () => ({}) };
      }) as unknown as typeof fetch;

      await service.inviteUser({ email: 'a@b.com' });
      await service.inviteUser({ email: 'a@b.com' });

      const tokenCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        (url as string).includes('/oauth/token'),
      );
      // Token should be fetched only once because it is cached
      expect(tokenCalls.length).toBe(1);
    });

    it('throws InternalServerErrorException when token fetch fails', async () => {
      const service = await buildService();

      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => 'Unauthorized',
      }) as unknown as typeof fetch;

      await expect(service.inviteUser({ email: 'e@f.com' })).rejects.toThrow(
        InternalServerErrorException,
      );
    });
  });

  // ── inviteUser ─────────────────────────────────────────────────────────────

  describe('inviteUser()', () => {
    it('throws InternalServerErrorException when not configured', async () => {
      const service = await buildService({ AUTH0_DOMAIN: '' });
      await expect(service.inviteUser({ email: 'e@test.com' })).rejects.toThrow(
        InternalServerErrorException,
      );
    });

    it('returns userId and email on success (management API path)', async () => {
      const service = await buildService();

      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ access_token: 'tok', expires_in: 86400 }), text: async () => '' };
        }
        if ((url as string).includes('/api/v2/users')) {
          return { ok: true, status: 201, headers: { get: () => 'application/json' }, json: async () => ({ user_id: 'auth0|created', email: 'new@test.com' }), text: async () => '' };
        }
        // change_password
        return { ok: true, status: 200, headers: { get: () => 'text/plain' }, text: async () => 'email sent', json: async () => ({}) };
      }) as unknown as typeof fetch;

      const result = await service.inviteUser({ email: 'new@test.com', nickname: 'Nick' });

      expect(result.email).toBe('new@test.com');
      expect(result.userId).toBe('auth0|created');
    });

    it('throws ConflictException when Auth0 returns 409 on management API', async () => {
      const service = await buildService();

      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ access_token: 'tok', expires_in: 86400 }), text: async () => '' };
        }
        // management user create returns 409
        return { ok: false, status: 409, headers: { get: () => 'application/json' }, text: async () => 'The user already exists.', json: async () => ({}) };
      }) as unknown as typeof fetch;

      await expect(service.inviteUser({ email: 'dup@test.com' })).rejects.toThrow(ConflictException);
    });

    it('does not fall back to dbconnections/signup when Management API is unavailable', async () => {
      const service = await buildService();

      global.fetch = jest.fn().mockImplementation(async (url: string) => {
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ access_token: 'tok', expires_in: 86400 }), text: async () => '' };
        }
        if ((url as string).includes('/api/v2/users')) {
          // Simulate client_credentials disabled
          return { ok: false, status: 403, headers: { get: () => 'application/json' }, text: async () => "Grant type 'client_credentials' not allowed for the client", json: async () => ({}) };
        }
        throw new Error(`unexpected Auth0 request: ${url}`);
      }) as unknown as typeof fetch;

      await expect(service.inviteUser({ email: 'fb@test.com' })).rejects.toThrow(
        InternalServerErrorException,
      );
      const signupCalls = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        (url as string).includes('/dbconnections/signup'),
      );
      expect(signupCalls).toHaveLength(0);
    });

    it('rolls back Auth0 user and re-throws when change_password fails', async () => {
      const service = await buildService();

      const deleteCalls: string[] = [];
      global.fetch = jest.fn().mockImplementation(async (url: string, init: RequestInit) => {
        if ((url as string).includes('/oauth/token')) {
          return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ access_token: 'tok', expires_in: 86400 }), text: async () => '' };
        }
        if ((url as string).includes('/api/v2/users') && (init as RequestInit).method === 'POST') {
          return { ok: true, status: 201, headers: { get: () => 'application/json' }, json: async () => ({ user_id: 'auth0|to-delete', email: 'fail@test.com' }), text: async () => '' };
        }
        if ((url as string).includes('/api/v2/users') && (init as RequestInit).method === 'DELETE') {
          deleteCalls.push(url as string);
          return { ok: true, status: 204, headers: { get: () => '' }, text: async () => '', json: async () => ({}) };
        }
        if ((url as string).includes('/dbconnections/change_password')) {
          return { ok: false, status: 500, headers: { get: () => 'text/plain' }, text: async () => 'Internal Error', json: async () => ({}) };
        }
        return { ok: true, status: 200, headers: { get: () => '' }, text: async () => '', json: async () => ({}) };
      }) as unknown as typeof fetch;

      await expect(service.inviteUser({ email: 'fail@test.com' })).rejects.toThrow(
        InternalServerErrorException,
      );
      // Rollback DELETE should have been called
      expect(deleteCalls.some((u) => u.includes('auth0%7Cto-delete'))).toBe(true);
    });
  });

});
