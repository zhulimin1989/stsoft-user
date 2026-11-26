import { Test, TestingModule } from '@nestjs/testing';
import {
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { Auth0AccountLinkPolicyService } from './auth0-account-link-policy.service';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { OnboardingProvisioningOutboxService } from './onboarding-provisioning-outbox.service';
import { TenantService } from '../tenant/tenant.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';
import { normalizeMainlandPhone } from '@ruidong/shared';

jest.setTimeout(15000);

const mockUser = {
  id: 'user-uuid-1',
  email: 'test@test.com',
  phone: null,
  password: '',
  nickname: 'tester',
  avatar: null,
  role: 'USER',
  isActive: true,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    userIdentity: {
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  let jwtService: { sign: jest.Mock; verify: jest.Mock };
  let redis: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
  let auth0AccountLinkPolicy: { canAutoLinkExistingUser: jest.Mock };
  let onboardingProvisioning: {
    enqueueDefaultFreePlan: jest.Mock;
    enqueueGrowthAttribution: jest.Mock;
  };
  let referralsService: { attribute: jest.Mock; onOrderCompleted: jest.Mock };
  let tenantService: {
    ensurePersonalTenantForUser: jest.Mock;
    acceptPendingInvitesForUser: jest.Mock;
  };
  let phoneLookup: {
    findUser: jest.Mock;
    writeData: jest.Mock;
  };

  beforeEach(async () => {
    mockUser.password = await bcrypt.hash('password123', 4);

    prisma = {
      user: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      userIdentity: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      // 交互式事务直接以 mock 本体充当 tx client
      $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
    };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock-token'),
      verify: jest.fn(),
    };

    redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue('OK'),
      del: jest.fn().mockResolvedValue(1),
    };

    auth0AccountLinkPolicy = {
      canAutoLinkExistingUser: jest.fn().mockResolvedValue({
        allowed: false,
        reason: 'email_auto_link_disabled',
      }),
    };

    onboardingProvisioning = {
      enqueueDefaultFreePlan: jest.fn().mockResolvedValue({
        id: 'onboarding-job-1',
        status: 'PENDING',
      }),
      enqueueGrowthAttribution: jest.fn().mockResolvedValue({
        id: 'growth-attribution-job-1',
        status: 'PENDING',
      }),
    };

    referralsService = {
      attribute: jest.fn().mockResolvedValue(undefined),
      onOrderCompleted: jest.fn().mockResolvedValue(undefined),
    };
    tenantService = {
      ensurePersonalTenantForUser: jest.fn().mockResolvedValue(undefined),
      acceptPendingInvitesForUser: jest.fn().mockResolvedValue(undefined),
    };
    phoneLookup = {
      findUser: jest.fn().mockResolvedValue(null),
      writeData: jest.fn((phone: string | null) => ({
        phone,
        phoneLookupKey: phone
          ? `lookup:${normalizeMainlandPhone(phone) ?? phone}`
          : null,
      })),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwtService },
        { provide: RedisService, useValue: redis },
        { provide: Auth0AccountLinkPolicyService, useValue: auth0AccountLinkPolicy },
        { provide: OnboardingProvisioningOutboxService, useValue: onboardingProvisioning },
        { provide: PhoneLookupService, useValue: phoneLookup },
        { provide: 'REFERRALS_SERVICE', useValue: referralsService },
        { provide: TenantService, useValue: tenantService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('test'),
            getOrThrow: jest.fn().mockReturnValue('test-jwt-secret'),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('register', () => {
    it('should register and return user + tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);

      const result = await service.register({
        email: 'test@test.com',
        password: 'password123',
      });

      expect(result.user.id).toBe('user-uuid-1');
      expect(result.tokens.accessToken).toBe('mock-token');
      expect(result.tokens.refreshToken).toBe('mock-token');
      expect(result.user).not.toHaveProperty('password');
      expect(onboardingProvisioning.enqueueDefaultFreePlan).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'user-uuid-1',
          email: 'test@test.com',
          phone: null,
          nickname: 'tester',
          isActive: true,
        }),
        'register_free',
      );
      expect(tenantService.acceptPendingInvitesForUser).not.toHaveBeenCalled();
    });

    it('should throw ConflictException for duplicate email', async () => {
      prisma.user.findUnique.mockResolvedValue(mockUser);

      await expect(
        service.register({ email: 'test@test.com', password: 'password123' }),
      ).rejects.toThrow(ConflictException);
    });

    it('should hash the password', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);

      await service.register({ email: 'new@test.com', password: 'password123' });

      const stored = prisma.user.create.mock.calls[0][0].data.password;
      expect(stored).not.toBe('password123');
      expect(await bcrypt.compare('password123', stored)).toBe(true);
    });

    // P2-D: 邀请裂变归因 hook
    it('calls referrals.attribute when referralCode is provided', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);

      const result = await service.register(
        {
          email: 'new@test.com',
          password: 'password123',
          referralCode: 'CODE1234',
          deviceId: 'dev-1',
        },
        { ip: '1.2.3.4' },
      );

      expect(result.user.id).toBe('user-uuid-1');
      expect(referralsService.attribute).toHaveBeenCalledWith({
        inviteeUserId: 'user-uuid-1',
        referralCode: 'CODE1234',
        inviteeIp: '1.2.3.4',
        deviceId: 'dev-1',
        user: {
          id: 'user-uuid-1',
          email: 'test@test.com',
          phone: null,
          nickname: 'tester',
          isActive: true,
          sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
        },
      });
    });

    it('does not block register when referrals.attribute throws', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);
      referralsService.attribute.mockRejectedValue(new Error('boom'));

      const result = await service.register(
        {
          email: 'new@test.com',
          password: 'password123',
          referralCode: 'CODE1234',
        },
        { ip: '1.2.3.4' },
      );

      expect(result.user.id).toBe('user-uuid-1');
      expect(result.tokens.accessToken).toBeDefined();
      expect(onboardingProvisioning.enqueueGrowthAttribution).toHaveBeenCalledWith(
        expect.objectContaining({
          inviteeUserId: 'user-uuid-1',
          referralCode: 'CODE1234',
        }),
      );
    });

    it('records a sign-up fact when no referral code is provided', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(mockUser);

      await service.register({
        email: 'new@test.com',
        password: 'password123',
      });

      expect(referralsService.attribute).toHaveBeenCalledWith(
        expect.objectContaining({
          inviteeUserId: 'user-uuid-1',
          referralCode: null,
          user: expect.objectContaining({ id: 'user-uuid-1' }),
        }),
      );
    });

    it('remembers pending referral attribution for Auth0 registration', async () => {
      await service.rememberPendingReferralAttribution('User@Test.com', {
        ip: '1.2.3.4',
        referralCode: 'CODE1234',
        deviceId: 'device-1',
        utmSource: 'zai',
      });

      expect(redis.set).toHaveBeenCalledWith(
        expect.stringMatching(/^auth0:pending_referral:/),
        expect.any(String),
        'EX',
        30 * 24 * 3600,
      );
      const payload = JSON.parse(redis.set.mock.calls[0][1]);
      expect(payload).toEqual({
        ip: '1.2.3.4',
        referralCode: 'CODE1234',
        deviceId: 'device-1',
        utmSource: 'zai',
      });
    });

    it('remembers ordinary UTM attribution for Auth0 registration', async () => {
      await service.rememberPendingReferralAttribution('User@Test.com', {
        ip: '1.2.3.4',
        deviceId: 'device-1',
        utmSource: 'engineering-blog',
        analyticsConsent: true,
        analyticsClientId: '123.456',
      });

      const payload = JSON.parse(redis.set.mock.calls[0][1]);
      expect(payload).toEqual({
        ip: '1.2.3.4',
        deviceId: 'device-1',
        utmSource: 'engineering-blog',
        analyticsConsent: true,
        analyticsClientId: '123.456',
      });
    });
  });

  describe('login', () => {
    it('should login and return user + tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(mockUser);
      prisma.user.update.mockResolvedValue({ ...mockUser, lastLoginAt: new Date() });

      const result = await service.login({
        email: 'test@test.com',
        password: 'password123',
      });

      expect(result.user.id).toBe('user-uuid-1');
      expect(result.tokens.accessToken).toBeDefined();
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-uuid-1' },
        data: { lastLoginAt: expect.any(Date) },
      });
      expect(tenantService.acceptPendingInvitesForUser).not.toHaveBeenCalled();
    });

    it('should throw for non-existent user', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'nope@test.com', password: 'password123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw for wrong password', async () => {
      prisma.user.findUnique.mockResolvedValue(mockUser);

      await expect(
        service.login({ email: 'test@test.com', password: 'wrong' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw for inactive user', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, isActive: false });

      await expect(
        service.login({ email: 'test@test.com', password: 'password123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

  });

  describe('refresh', () => {
    it('does not issue or consume tokens when application revalidation denies refresh', async () => {
      jwtService.verify.mockReturnValue({ sub: mockUser.id, jti: 'old' });
      redis.get.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(mockUser);
      const validate = jest.fn().mockRejectedValue(new UnauthorizedException('app access revoked'));
      await expect(service.refresh('valid', validate)).rejects.toThrow('app access revoked');
      expect(validate).toHaveBeenCalledWith(mockUser.id);
      expect(redis.set).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
    });

    it('should issue new tokens for valid refresh token', async () => {
      jwtService.verify.mockReturnValue({ sub: 'user-uuid-1', jti: 'jti-1' });
      prisma.user.findUnique.mockResolvedValue(mockUser);

      const result = await service.refresh('valid-refresh-token');

      expect(result.user.id).toBe('user-uuid-1');
      expect(result.tokens.accessToken).toBeDefined();
      // Old refresh token should be blacklisted
      expect(redis.set).toHaveBeenCalledWith(
        'bl:jti-1',
        '1',
        'EX',
        expect.any(Number),
      );
    });

    it('should throw for blacklisted refresh token', async () => {
      jwtService.verify.mockReturnValue({ sub: 'user-uuid-1', jti: 'jti-1' });
      redis.get.mockResolvedValue('1');

      await expect(service.refresh('blacklisted-token')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should throw for invalid refresh token', async () => {
      jwtService.verify.mockImplementation(() => {
        throw new Error('invalid');
      });

      await expect(service.refresh('bad-token')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('logout', () => {
    it('should blacklist the refresh token', async () => {
      jwtService.verify.mockReturnValue({ sub: 'user-uuid-1', jti: 'jti-1' });

      await service.logout('valid-refresh-token');

      expect(redis.set).toHaveBeenCalledWith(
        'bl:jti-1',
        '1',
        'EX',
        expect.any(Number),
      );
    });

    it('should not throw for invalid token', async () => {
      jwtService.verify.mockImplementation(() => {
        throw new Error('invalid');
      });

      await expect(service.logout('bad-token')).resolves.not.toThrow();
    });
  });

  describe('generateTokens (regression for explicit expiresIn)', () => {
    beforeEach(() => {
      prisma.user.create.mockResolvedValue(mockUser);
      prisma.user.findUnique.mockResolvedValue(null);
    });

    async function driveGenerate(): Promise<void> {
      // Trigger generateTokens via the public register path.
      await service.register({
        email: 'e@t.com',
        password: 'password123',
        nickname: 'n',
      });
    }

    it('signs access token with expiresIn=15m explicitly', async () => {
      await driveGenerate();
      // First sign call is the access token.
      const accessCall = jwtService.sign.mock.calls[0];
      expect(accessCall).toBeDefined();
      expect(accessCall[1]).toMatchObject({ expiresIn: '15m' });
    });

    it('access token payload has sub and role, NO jti', async () => {
      await driveGenerate();
      const [payload] = jwtService.sign.mock.calls[0];
      expect(payload).toEqual(expect.objectContaining({ sub: expect.any(String), role: expect.any(String) }));
      expect(payload).not.toHaveProperty('jti');
    });

    it('signs refresh token with expiresIn=7d and dedicated secret', async () => {
      await driveGenerate();
      const refreshCall = jwtService.sign.mock.calls[1];
      expect(refreshCall).toBeDefined();
      const opts = refreshCall[1];
      expect(opts).toMatchObject({ expiresIn: '7d' });
      // The refresh token must use a distinct secret (not the default JwtModule secret).
      expect(opts).toHaveProperty('secret');
      expect(typeof opts.secret).toBe('string');
      expect(opts.secret.length).toBeGreaterThan(0);
    });

    it('refresh token payload contains sub and a fresh jti', async () => {
      await driveGenerate();
      const [payload] = jwtService.sign.mock.calls[1];
      expect(payload).toHaveProperty('sub');
      expect(payload).toHaveProperty('jti');
      expect(typeof payload.jti).toBe('string');
      expect(payload.jti).not.toBe('');
    });

    it('access and refresh jti differ for each invocation (unique per login)', async () => {
      await driveGenerate();
      prisma.user.findUnique.mockResolvedValueOnce({ ...mockUser, email: 'e2@t.com' });
      await service.register({ email: 'e2@t.com', password: 'password123', nickname: 'n' }).catch(() => {});
      // 4 sign calls expected (2 registers × 2 tokens). jti should differ between the two refresh tokens.
      const refreshPayloads = jwtService.sign.mock.calls
        .filter((_, i) => i % 2 === 1)
        .map((c) => c[0]);
      const jtis = refreshPayloads.map((p) => p.jti);
      const unique = new Set(jtis);
      expect(unique.size).toBe(jtis.length);
    });

    it('refresh expiresIn is not silently copied from access token config', async () => {
      await driveGenerate();
      const accessOpts = jwtService.sign.mock.calls[0][1];
      const refreshOpts = jwtService.sign.mock.calls[1][1];
      expect(accessOpts.expiresIn).toBe('15m');
      expect(refreshOpts.expiresIn).toBe('7d');
      expect(accessOpts.expiresIn).not.toBe(refreshOpts.expiresIn);
    });
  });

  describe('loginWithAuth0', () => {
    const auth0Sub = 'auth0|abc123';
    const email = 'oauth@test.com';

    it('should login existing identity user and update lastLoginAt', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue({
        id: 'identity-1',
        email,
        emailVerified: true,
        raw: '{}',
        user: { ...mockUser, id: 'user-uuid-2' },
      });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-2' });
      const result = await service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
      });

      expect(result.user.id).toBe('user-uuid-2');
      expect(auth0AccountLinkPolicy.canAutoLinkExistingUser).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'user-uuid-2' } }),
      );
      expect(prisma.userIdentity.update).toHaveBeenCalledWith({
        where: { id: 'identity-1' },
        data: expect.objectContaining({ email, emailVerified: true }),
      });
      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-uuid-2' }),
        { email },
      );
    });

    it('should throw UnauthorizedException for disabled identity user', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue({
        user: { ...mockUser, isActive: false },
      });

      await expect(service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
      })).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should reject unverified Auth0 email before linking or creating a local user', async () => {
      await expect(service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: false,
      })).rejects.toThrow(
        UnauthorizedException,
      );

      expect(prisma.userIdentity.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
    });

    it('rejects existing email user auto-link by default', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, id: 'user-uuid-3' });

      await expect(service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
        connection: 'Username-Password-Authentication',
      })).rejects.toThrow(ConflictException);

      expect(auth0AccountLinkPolicy.canAutoLinkExistingUser).toHaveBeenCalledWith({
        user: expect.objectContaining({ id: 'user-uuid-3' }),
        profile: expect.objectContaining({
          email,
          emailVerified: true,
          connection: 'Username-Password-Authentication',
        }),
      });
      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('links identity to an existing email user only when policy allows it', async () => {
      auth0AccountLinkPolicy.canAutoLinkExistingUser.mockResolvedValue({ allowed: true });
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, id: 'user-uuid-3' });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-3', externalId: auth0Sub });
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
        connection: 'Username-Password-Authentication',
        identityProvider: 'auth0',
      });

      expect(result.user.id).toBe('user-uuid-3');
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider: 'auth0',
            subject: auth0Sub,
            email,
            raw: JSON.stringify({
              connection: 'Username-Password-Authentication',
              identityProvider: 'auth0',
              organizationId: null,
            }),
          }),
        }),
      );
    });

    it('should throw for disabled email-matched user', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, isActive: false });

      await expect(service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
      })).rejects.toThrow(
        UnauthorizedException,
      );
      expect(auth0AccountLinkPolicy.canAutoLinkExistingUser).not.toHaveBeenCalled();
    });

    it('should create new user + identity when no match found', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      const newUser = { ...mockUser, id: 'user-uuid-new', email };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
        connection: 'google-oauth2',
        identityProvider: 'google-oauth2',
      });

      expect(result.user.id).toBe('user-uuid-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email, externalId: auth0Sub }),
        }),
      );
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            provider: 'auth0',
            subject: auth0Sub,
            raw: JSON.stringify({
              connection: 'google-oauth2',
              identityProvider: 'google-oauth2',
              organizationId: null,
            }),
          }),
        }),
      );
      expect(auth0AccountLinkPolicy.canAutoLinkExistingUser).not.toHaveBeenCalled();
    });

    it('applies pending referral attribution when creating a new Auth0 user', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      const newUser = { ...mockUser, id: 'user-uuid-new', email };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});
      redis.get.mockImplementation(async (key: string) => {
        if (!key.startsWith('auth0:pending_referral:')) return null;
        return JSON.stringify({
          referralCode: 'CODE1234',
          deviceId: 'device-1',
          utmSource: 'zai',
        });
      });

      await service.loginWithAuth0(auth0Sub, {
        email,
        emailVerified: true,
      }, { ip: '5.6.7.8' });

      expect(redis.del).toHaveBeenCalledWith(expect.stringMatching(/^auth0:pending_referral:/));
      expect(referralsService.attribute).toHaveBeenCalledWith(
        expect.objectContaining({
          inviteeUserId: 'user-uuid-new',
          referralCode: 'CODE1234',
          inviteeIp: '5.6.7.8',
          deviceId: 'device-1',
          utmSource: 'zai',
        }),
      );
    });

    it('should create new user without email when no email provided', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'user-uuid-noemail', email: null });
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithAuth0(auth0Sub);

      expect(result.user.id).toBe('user-uuid-noemail');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: null }),
        }),
      );
    });

    it('logto falls back to the pre-migration auth0 identity with the same subject', async () => {
      prisma.userIdentity.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'identity-legacy',
          email,
          emailVerified: true,
          raw: '{}',
          user: { ...mockUser, id: 'user-uuid-legacy' },
        });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-legacy' });

      const result = await service.loginWithAuth0(
        auth0Sub,
        { email, emailVerified: true },
        {},
        'logto',
      );

      expect(result.user.id).toBe('user-uuid-legacy');
      expect(prisma.userIdentity.findUnique).toHaveBeenNthCalledWith(1, expect.objectContaining({
        where: { provider_subject: { provider: 'logto', subject: auth0Sub } },
      }));
      expect(prisma.userIdentity.findUnique).toHaveBeenNthCalledWith(2, expect.objectContaining({
        where: { provider_subject: { provider: 'auth0', subject: auth0Sub } },
      }));
      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('logto creates new identities with provider=logto and never falls back for auth0', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({ ...mockUser, id: 'user-uuid-logto', email });
      prisma.userIdentity.create.mockResolvedValue({});

      await service.loginWithAuth0('logtoNative01', { email, emailVerified: true }, {}, 'logto');

      expect(prisma.userIdentity.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ provider: 'logto', subject: 'logtoNative01' }),
      }));

      prisma.userIdentity.findUnique.mockClear();
      await service.loginWithAuth0(auth0Sub, { email, emailVerified: true });
      expect(prisma.userIdentity.findUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe('loginWithLogto', () => {
    const logtoSub = 'logto|abc123';
    const email = 'victim@test.com';
    const phone = '13800138000';

    it('identity 命中时直接放行，不走 phone/email 匹配', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue({
        id: 'identity-1',
        email: null,
        emailVerified: false,
        raw: '{}',
        user: { ...mockUser, id: 'user-uuid-2' },
      });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-2', phone });

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: true,
        phone,
        phoneVerified: true,
      });

      expect(result.user.id).toBe('user-uuid-2');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'user-uuid-2' },
        data: expect.objectContaining({ phone, lastLoginAt: expect.any(Date) }),
      });
      expect(prisma.userIdentity.update).toHaveBeenCalledWith({
        where: { id: 'identity-1' },
        data: expect.objectContaining({
          email,
          emailVerified: true,
          raw: JSON.stringify({ verifiedPhone: phone }),
        }),
      });
      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-uuid-2' }),
        { email, phone },
      );
    });

    it('identity 命中时规范化带 +86 的 verified phone 后再认领邀请', async () => {
      const identityUser = {
        ...mockUser,
        id: 'user-uuid-2',
        phone,
      };
      prisma.userIdentity.findUnique.mockResolvedValue({
        id: 'identity-1',
        email: null,
        emailVerified: false,
        raw: JSON.stringify({ verifiedPhone: phone }),
        user: identityUser,
      });
      prisma.user.update.mockResolvedValue(identityUser);

      await service.loginWithLogto(logtoSub, {
        phone: `+86 ${phone}`,
        phoneVerified: true,
      });

      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'user-uuid-2' }),
        { email: null, phone },
      );
    });

    it('identity 命中已注销/停用用户时拒绝，不重新创建本地用户', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue({
        user: { ...mockUser, id: 'deleted-user', isActive: false },
      });

      await expect(
        service.loginWithLogto(logtoSub, {
          phone,
          phoneVerified: true,
        }),
      ).rejects.toThrow(UnauthorizedException);

      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
    });

    it('emailVerified=true 时允许绑定已有同 email 用户', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, id: 'user-uuid-3', email });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-3', externalId: logtoSub });
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: true,
      });

      expect(result.user.id).toBe('user-uuid-3');
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: 'user-uuid-3',
            provider: 'logto',
            subject: logtoSub,
          }),
        }),
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('email 匹配已有账号时补齐无人占用的 verified phone 并认领手机号邀请', async () => {
      const emailOwner = { ...mockUser, id: 'email-owner', email, phone: null };
      const hydrated = { ...emailOwner, phone, externalId: logtoSub };
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(emailOwner);
      prisma.user.update.mockResolvedValue(hydrated);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: true,
        phone,
        phoneVerified: true,
      });

      expect(result.user.phone).toBe(phone);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'email-owner' },
        data: expect.objectContaining({ phone, externalId: logtoSub }),
      });
      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'email-owner', phone }),
        { email, phone },
      );
    });

    it('phone 匹配已有账号时补齐无人占用的 verified email 并认领邮箱邀请', async () => {
      const phoneOwner = { ...mockUser, id: 'phone-owner', email: null, phone };
      const hydrated = { ...phoneOwner, email, externalId: logtoSub };
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockResolvedValue(phoneOwner);
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.update.mockResolvedValue(hydrated);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: true,
        phone,
        phoneVerified: true,
      });

      expect(result.user.email).toBe(email);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'phone-owner' },
        data: expect.objectContaining({ email, externalId: logtoSub }),
      });
      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'phone-owner', email }),
        { email, phone },
      );
    });

    it('未验证 email 不得绑定已有同 email 用户（防账号接管），新建用户且 email 置空', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, id: 'user-uuid-3', email });
      const newUser = { ...mockUser, id: 'user-uuid-new', email: null };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: false,
      });

      expect(result.user.id).toBe('user-uuid-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: null, externalId: logtoSub }),
        }),
      );
      // 不得把 logto 身份绑到被撞 email 的已有用户上
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-uuid-new' }),
        }),
      );
    });

    it('phoneVerified=true 时允许绑定已有同 phone 用户', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockResolvedValue({ ...mockUser, id: 'user-uuid-4', phone });
      prisma.user.update.mockResolvedValue({ ...mockUser, id: 'user-uuid-4', externalId: logtoSub });
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        phone,
        phoneVerified: true,
      });

      expect(result.user.id).toBe('user-uuid-4');
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-uuid-4', subject: logtoSub }),
        }),
      );
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('带格式的 verified phone 仍命中历史 +86 手机号用户', async () => {
      const legacyPhone = '+86 138-0013-8000';
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockResolvedValue({
        ...mockUser,
        id: 'user-uuid-4',
        phone: legacyPhone,
      });
      prisma.user.update.mockResolvedValue({
        ...mockUser,
        id: 'user-uuid-4',
        phone: legacyPhone,
        externalId: logtoSub,
      });
      prisma.userIdentity.create.mockResolvedValue({});

      await service.loginWithLogto(logtoSub, {
        phone: legacyPhone,
        phoneVerified: true,
      });

      expect(phoneLookup.findUser).toHaveBeenCalledWith(phone);
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-uuid-4' }),
        }),
      );
    });

    it('phoneVerified 缺失时不得绑定已有同 phone 用户，新建用户且 phone 置空', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      const newUser = { ...mockUser, id: 'user-uuid-new', phone: null };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, { phone });

      expect(result.user.id).toBe('user-uuid-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ phone: null, externalId: logtoSub }),
        }),
      );
      expect(prisma.userIdentity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ userId: 'user-uuid-new' }),
        }),
      );
    });

    it('均已验证且无归属冲突时新建用户并保留联系方式', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      const newUser = { ...mockUser, id: 'user-uuid-new', email, phone };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: true,
        phone,
        phoneVerified: true,
      });

      expect(result.user.id).toBe('user-uuid-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email, phone }),
        }),
      );
    });

    it('未验证的 email/phone 即使无人占用也不落库（防占用他人联系方式）', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);
      const newUser = { ...mockUser, id: 'user-uuid-new', email: null, phone: null };
      prisma.user.create.mockResolvedValue(newUser);
      prisma.userIdentity.create.mockResolvedValue({});

      const result = await service.loginWithLogto(logtoSub, {
        email,
        emailVerified: false,
        phone,
        phoneVerified: false,
      });

      expect(result.user.id).toBe('user-uuid-new');
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ email: null, phone: null }),
        }),
      );
    });

    it('verified phone 与 verified email 分别命中不同用户时拒绝（归属冲突）', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockResolvedValue({ ...mockUser, id: 'user-uuid-a', phone });
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, id: 'user-uuid-b', email });

      await expect(
        service.loginWithLogto(logtoSub, {
          email,
          emailVerified: true,
          phone,
          phoneVerified: true,
        }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('verified phone 命中多个历史格式账号时拒绝绑定', async () => {
      prisma.userIdentity.findUnique.mockResolvedValue(null);
      phoneLookup.findUser.mockRejectedValue(
        new ConflictException('该手机号关联多个历史账号，请联系管理员处理'),
      );

      await expect(service.loginWithLogto(logtoSub, {
        phone,
        phoneVerified: true,
      })).rejects.toThrow('该手机号关联多个历史账号');

      expect(prisma.userIdentity.create).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('ensureDefaultFreePlan', () => {
    it('queues default free provisioning in the onboarding outbox', async () => {
      await service.ensureDefaultFreePlan('user-uuid-1');

      expect(onboardingProvisioning.enqueueDefaultFreePlan).toHaveBeenCalledWith(
        'user-uuid-1',
        'register_free',
      );
    });

    it('should swallow errors and not throw', async () => {
      onboardingProvisioning.enqueueDefaultFreePlan.mockRejectedValueOnce(new Error('db error'));

      await expect(service.ensureDefaultFreePlan('user-uuid-1')).resolves.not.toThrow();
    });
  });

  describe('refresh – user not found or inactive', () => {
    it('should throw when user is not found after valid token', async () => {
      jwtService.verify.mockReturnValue({ sub: 'missing-user', jti: 'jti-x' });
      redis.get.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.refresh('valid-token')).rejects.toThrow(UnauthorizedException);
    });

    it('should throw when user is inactive after valid token', async () => {
      jwtService.verify.mockReturnValue({ sub: 'user-uuid-1', jti: 'jti-y' });
      redis.get.mockResolvedValue(null);
      prisma.user.findUnique.mockResolvedValue({ ...mockUser, isActive: false });

      await expect(service.refresh('valid-token')).rejects.toThrow(UnauthorizedException);
    });
  });
});
