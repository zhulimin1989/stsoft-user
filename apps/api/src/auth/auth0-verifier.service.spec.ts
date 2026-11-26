import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';

// ─── Module-level mocks (must come before importing the service) ─────────────

// We mock jsonwebtoken at the module level so every test controls decode/verify
const mockJwtDecode = jest.fn();
const mockJwtVerify = jest.fn();

jest.mock('jsonwebtoken', () => ({
  decode: (...args: unknown[]) => mockJwtDecode(...args),
  verify: (...args: unknown[]) => mockJwtVerify(...args),
}));

// We mock jwks-rsa to avoid network calls
const mockGetSigningKey = jest.fn();

jest.mock('jwks-rsa', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    getSigningKey: mockGetSigningKey,
  })),
}));

import { Auth0VerifierService } from './auth0-verifier.service';

// ─── helpers ─────────────────────────────────────────────────────────────────

async function buildService(overrides: Record<string, string> = {}): Promise<Auth0VerifierService> {
  const defaults: Record<string, string> = {
    AUTH0_DOMAIN: 'test.auth0.com',
    AUTH0_AUDIENCE: 'https://api.test.com/',
    AUTH0_CLIENT_ID: 'client-id-123',
    AUTH0_DB_CONNECTION: 'Username-Password-Authentication',
    ...overrides,
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      Auth0VerifierService,
      {
        provide: ConfigService,
        useValue: {
          get: jest.fn((key: string) => defaults[key] ?? null),
        },
      },
    ],
  }).compile();

  return module.get<Auth0VerifierService>(Auth0VerifierService);
}

// ─── tests ────────────────────────────────────────────────────────────────────

describe('Auth0VerifierService', () => {
  const FAKE_PUBLIC_KEY = 'fake-public-key';
  const FAKE_TOKEN = 'header.payload.signature';

  beforeEach(() => {
    jest.clearAllMocks();

    // Default: decode returns a valid-looking decoded token
    mockJwtDecode.mockReturnValue({
      header: { kid: 'key-1', alg: 'RS256' },
      payload: { sub: 'auth0|user1', email: 'user@test.com', email_verified: true },
    });

    // Default: getSigningKey resolves successfully
    mockGetSigningKey.mockResolvedValue({
      getPublicKey: () => FAKE_PUBLIC_KEY,
    });

    // Default: verify succeeds on first audience attempt
    mockJwtVerify.mockImplementation(() => ({
      sub: 'auth0|user1',
      email: 'user@test.com',
      email_verified: true,
    }));
  });

  // ── early returns ─────────────────────────────────────────────────────────

  describe('early-return cases', () => {
    it('returns null when domain is not configured', async () => {
      const service = await buildService({ AUTH0_DOMAIN: '' });
      const result = await service.verify(FAKE_TOKEN);
      expect(result).toBeNull();
    });

    it('returns null when jwt.decode returns null', async () => {
      mockJwtDecode.mockReturnValue(null);
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);
      expect(result).toBeNull();
    });

    it('returns null when jwt.decode returns a plain string', async () => {
      mockJwtDecode.mockReturnValue('not-an-object');
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);
      expect(result).toBeNull();
    });
  });

  // ── signing key retrieval ─────────────────────────────────────────────────

  describe('signing key retrieval', () => {
    it('returns null when getSigningKey throws', async () => {
      mockGetSigningKey.mockRejectedValue(new Error('JWKS fetch failed'));
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);
      expect(result).toBeNull();
    });

    it('calls getSigningKey with the kid from the decoded token header', async () => {
      const service = await buildService();
      await service.verify(FAKE_TOKEN);
      expect(mockGetSigningKey).toHaveBeenCalledWith('key-1');
    });
  });

  // ── successful verification ───────────────────────────────────────────────

  describe('successful verification', () => {
    it('returns sub, email, emailVerified on a valid token', async () => {
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).toEqual({
        sub: 'auth0|user1',
        email: 'user@test.com',
        emailVerified: true,
        connection: 'Username-Password-Authentication',
        identityProvider: 'auth0',
        organizationId: undefined,
      });
    });

    it('returns result with email undefined when payload has no email', async () => {
      mockJwtVerify.mockReturnValue({ sub: 'auth0|no-email' });
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).not.toBeNull();
      expect(result!.sub).toBe('auth0|no-email');
      expect(result!.email).toBeUndefined();
    });

    it('returns emailVerified=false when payload has email_verified false', async () => {
      mockJwtVerify.mockReturnValue({ sub: 'auth0|u2', email: 'u@t.com', email_verified: false });
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result!.emailVerified).toBe(false);
    });

    it('uses a configured Auth0 connection claim before subject inference', async () => {
      mockJwtVerify.mockReturnValue({
        sub: 'samlp|enterprise-user',
        email: 'u@enterprise.com',
        email_verified: true,
        'https://example.com/claims/connection': 'acme-saml',
        org_id: 'org_123',
      });
      const service = await buildService({
        AUTH0_CONNECTION_CLAIM: 'https://example.com/claims/connection',
      });
      const result = await service.verify(FAKE_TOKEN);

      expect(result).toEqual(expect.objectContaining({
        sub: 'samlp|enterprise-user',
        connection: 'acme-saml',
        identityProvider: 'samlp',
        organizationId: 'org_123',
      }));
    });

    it('falls back to the subject provider for social Auth0 identities', async () => {
      mockJwtVerify.mockReturnValue({
        sub: 'google-oauth2|user1',
        email: 'u@gmail.com',
        email_verified: true,
      });
      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).toEqual(expect.objectContaining({
        connection: 'google-oauth2',
        identityProvider: 'google-oauth2',
      }));
    });
  });

  // ── audience fallback ─────────────────────────────────────────────────────

  describe('audience fallback loop', () => {
    it('falls back to client_id audience when primary audience fails', async () => {
      let callCount = 0;
      mockJwtVerify.mockImplementation(() => {
        callCount++;
        if (callCount === 1) throw new Error('audience mismatch');
        return { sub: 'auth0|u3', email: 'u3@test.com', email_verified: true };
      });

      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).not.toBeNull();
      expect(result!.sub).toBe('auth0|u3');
      expect(callCount).toBe(2);
    });

    it('rejects token when all explicit audiences fail', async () => {
      let callCount = 0;
      mockJwtVerify.mockImplementation(() => {
        callCount++;
        throw new Error('audience mismatch');
      });

      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).toBeNull();
      expect(callCount).toBe(2);
      for (const [, , options] of mockJwtVerify.mock.calls) {
        expect(options).toEqual(expect.objectContaining({
          audience: expect.any(String),
        }));
      }
    });

    it('returns null when all audience attempts fail', async () => {
      mockJwtVerify.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      const service = await buildService();
      const result = await service.verify(FAKE_TOKEN);

      expect(result).toBeNull();
    });

    it('deduplicates audience list when audience equals clientId', async () => {
      // When AUTH0_AUDIENCE === AUTH0_CLIENT_ID the dedup logic should remove duplicates
      const service = await buildService({
        AUTH0_AUDIENCE: 'same-value',
        AUTH0_CLIENT_ID: 'same-value',
      });

      mockJwtVerify.mockReturnValue({ sub: 'auth0|dedup' });
      const result = await service.verify(FAKE_TOKEN);

      // Should succeed and not call verify more times than the deduplicated list size
      expect(result).not.toBeNull();
      // Unique audiences: ['same-value']; first attempt succeeds.
      expect(mockJwtVerify).toHaveBeenCalledTimes(1);
    });

    it('returns null when no allowed audience is configured', async () => {
      const service = await buildService({
        AUTH0_AUDIENCE: '',
        AUTH0_CLIENT_ID: '',
      });

      const result = await service.verify(FAKE_TOKEN);

      expect(result).toBeNull();
      expect(mockJwtVerify).not.toHaveBeenCalled();
    });
  });

  // ── verifier construction without domain ─────────────────────────────────

  describe('construction without domain', () => {
    it('does not create jwksClient when domain is empty', async () => {
      const jwksRsa = require('jwks-rsa').default as jest.Mock;
      jwksRsa.mockClear();

      await buildService({ AUTH0_DOMAIN: '' });

      // jwks-rsa constructor should not be called
      expect(jwksRsa).not.toHaveBeenCalled();
    });
  });
});
