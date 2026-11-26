import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { UserService } from './user.service';
import { UserRepository } from './user.repository';
import { AuthService } from '../auth/auth.service';
import { LogtoService } from '../auth/logto.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';
import { BillingUsageClient } from '../billing/billing-usage.client';
import { TenantService } from '../tenant/tenant.service';
import { PrismaService } from '../prisma/prisma.service';
import { UserMirrorOutboxService } from '../internal/user-mirror-outbox.service';

jest.mock('bcrypt', () => ({
  hash: jest.fn(async (password: string | Buffer) => `hashed:${String(password)}`),
  compare: jest.fn(async (password: string | Buffer, encrypted: string) =>
    encrypted === `hashed:${String(password)}`),
}));

const mockUser = {
  id: 'user-uuid-1',
  email: 'test@test.com',
  phone: null,
  password: '',
  nickname: 'tester',
  avatar: null,
  preferredLanguage: null,
  role: 'USER',
  isActive: true,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
};

const sanitizedUser = {
  id: 'user-uuid-1',
  email: 'test@test.com',
  phone: null,
  nickname: 'tester',
  avatar: null,
  preferredLanguage: null,
  role: 'USER',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};


describe('UserService', () => {
  let service: UserService;
  let runtimeConfig: { isDomestic: jest.Mock };
  let userRepository: {
    findById: jest.Mock;
    findByPhone: jest.Mock;
    updatePhone: jest.Mock;
    updateProfile: jest.Mock;
    updatePassword: jest.Mock;
    softDeleteUser: jest.Mock;
    revokeAllApiKeys: jest.Mock;
    findSoleOwnedNonPersonalTenants: jest.Mock;
    listApiKeyIdsOfUser: jest.Mock;
    hasIdentityProvider: jest.Mock;
  };
  let logtoService: {
    sendOwnerTransferSms: jest.Mock;
    sendResetPasswordEmail: jest.Mock;
    sendDeleteAccountEmail: jest.Mock;
    sendPhoneBindingEmail: jest.Mock;
    sendCurrentEmailChangeCode: jest.Mock;
    sendUnbindEmailCode: jest.Mock;
    resetPasswordByEmail: jest.Mock;
    bindPhoneByEmailVerify: jest.Mock;
    deleteAccountByEmailCode: jest.Mock;
    deleteAccountByPhoneCode: jest.Mock;
    getUserAccessToken: jest.Mock;
    clearUserAccessToken: jest.Mock;
    updatePassword: jest.Mock;
    sendBindPhoneSms: jest.Mock;
    sendResetPasswordSms: jest.Mock;
    sendUnbindPhoneSms: jest.Mock;
    resetPasswordBySms: jest.Mock;
    updatePhoneByCurrentVerify: jest.Mock;
  };
  let billingClient: { getApiKeyUsageStats: jest.Mock };
  let tenantService: { acceptPendingInvitesForUser: jest.Mock };
  let prisma: { $transaction: jest.Mock };
  let userMirrorOutbox: { enqueueWithTx: jest.Mock };

  beforeEach(async () => {
    runtimeConfig = { isDomestic: jest.fn().mockResolvedValue(false) };
    mockUser.password = await bcrypt.hash('password123', 4);

    userRepository = {
      findById: jest.fn(),
      findByPhone: jest.fn(),
      updatePhone: jest.fn(),
      updateProfile: jest.fn(),
      updatePassword: jest.fn(),
      softDeleteUser: jest.fn(),
      revokeAllApiKeys: jest.fn().mockResolvedValue(undefined),
      findSoleOwnedNonPersonalTenants: jest.fn().mockResolvedValue([]),
      listApiKeyIdsOfUser: jest.fn(),
      hasIdentityProvider: jest.fn().mockResolvedValue(false),
    };
    logtoService = {
      sendOwnerTransferSms: jest.fn().mockResolvedValue(undefined),
      sendResetPasswordEmail: jest.fn().mockResolvedValue(undefined),
      sendDeleteAccountEmail: jest.fn().mockResolvedValue(undefined),
      sendPhoneBindingEmail: jest.fn().mockResolvedValue(undefined),
      sendCurrentEmailChangeCode: jest.fn().mockResolvedValue(undefined),
      sendUnbindEmailCode: jest.fn().mockResolvedValue(undefined),
      resetPasswordByEmail: jest.fn().mockResolvedValue(undefined),
      bindPhoneByEmailVerify: jest.fn().mockResolvedValue(undefined),
      deleteAccountByEmailCode: jest.fn().mockResolvedValue(undefined),
      deleteAccountByPhoneCode: jest.fn().mockResolvedValue(undefined),
      getUserAccessToken: jest.fn().mockResolvedValue('logto-at-1'),
      clearUserAccessToken: jest.fn().mockResolvedValue(undefined),
      updatePassword: jest.fn().mockResolvedValue(undefined),
      sendBindPhoneSms: jest.fn().mockResolvedValue(undefined),
      sendResetPasswordSms: jest.fn().mockResolvedValue(undefined),
      sendUnbindPhoneSms: jest.fn().mockResolvedValue(undefined),
      resetPasswordBySms: jest.fn().mockResolvedValue(undefined),
      updatePhoneByCurrentVerify: jest.fn().mockResolvedValue(undefined),
    };
    billingClient = {
      getApiKeyUsageStats: jest.fn(),
    };
    tenantService = {
      acceptPendingInvitesForUser: jest.fn().mockResolvedValue(undefined),
    };
    prisma = {
      $transaction: jest.fn().mockImplementation(async (fn: (tx: object) => unknown) => fn({})),
    };
    userMirrorOutbox = {
      enqueueWithTx: jest.fn().mockResolvedValue({ id: 'mirror-job-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: UserRepository, useValue: userRepository },
        { provide: BillingUsageClient, useValue: billingClient },
        {
          provide: AuthService,
          useValue: {
            sanitizeUser: jest.fn().mockReturnValue(sanitizedUser),
          },
        },
        { provide: LogtoService, useValue: logtoService },
        { provide: RuntimeConfigService, useValue: runtimeConfig },
        { provide: TenantService, useValue: tenantService },
        { provide: PrismaService, useValue: prisma },
        { provide: UserMirrorOutboxService, useValue: userMirrorOutbox },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  describe('getProfile', () => {
    it('should return user profile', async () => {
      userRepository.findById.mockResolvedValue(mockUser);

      const result = await service.getProfile('user-uuid-1');

      expect(result.id).toBe('user-uuid-1');
      expect(result).not.toHaveProperty('password');
    });

    it('should throw NotFoundException for non-existent user', async () => {
      userRepository.findById.mockResolvedValue(null);

      await expect(service.getProfile('bad-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateProfile', () => {
    it('should update nickname', async () => {
      userRepository.updateProfile.mockResolvedValue({
        ...mockUser,
        nickname: 'new name',
      });

      const result = await service.updateProfile('user-uuid-1', {
        nickname: 'new name',
      });

      expect(userRepository.updateProfile).toHaveBeenCalledWith(
        'user-uuid-1',
        { nickname: 'new name' },
      );
      expect(result).toBeDefined();
    });

    it('should update avatar', async () => {
      userRepository.updateProfile.mockResolvedValue({
        ...mockUser,
        avatar: 'http://x/y.png',
      });

      await service.updateProfile('user-uuid-1', { avatar: 'http://x/y.png' });

      expect(userRepository.updateProfile).toHaveBeenCalledWith(
        'user-uuid-1',
        { avatar: 'http://x/y.png' },
      );
    });

    it('should update the preferred language', async () => {
      userRepository.updateProfile.mockResolvedValue({
        ...mockUser,
        preferredLanguage: 'en',
      });

      await service.updateProfile('user-uuid-1', { preferredLanguage: 'en' });

      expect(userRepository.updateProfile).toHaveBeenCalledWith(
        'user-uuid-1',
        { preferredLanguage: 'en' },
      );
    });

    it('should not include undefined fields in update', async () => {
      userRepository.updateProfile.mockResolvedValue(mockUser);

      await service.updateProfile('user-uuid-1', { nickname: 'only nickname' });

      const call = userRepository.updateProfile.mock.calls[0][1];
      expect(call).not.toHaveProperty('avatar');
    });
  });

  describe('changePassword', () => {
    it('should change password with correct old password', async () => {
      userRepository.findById.mockResolvedValue(mockUser);
      userRepository.updatePassword.mockResolvedValue(mockUser);

      await expect(
        service.changePassword('user-uuid-1', {
          oldPassword: 'password123',
          newPassword: 'newpassword123',
        }),
      ).resolves.not.toThrow();

      const hashedArg = userRepository.updatePassword.mock.calls[0][1];
      expect(hashedArg).not.toBe('newpassword123');
      expect(await bcrypt.compare('newpassword123', hashedArg)).toBe(true);
    });

    it('should throw for wrong old password', async () => {
      userRepository.findById.mockResolvedValue(mockUser);

      await expect(
        service.changePassword('user-uuid-1', {
          oldPassword: 'wrongpassword',
          newPassword: 'newpassword123',
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(userRepository.updatePassword).not.toHaveBeenCalled();
    });

    it('should throw for non-existent user', async () => {
      userRepository.findById.mockResolvedValue(null);

      await expect(
        service.changePassword('bad-id', {
          oldPassword: 'password123',
          newPassword: 'newpassword123',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('calls Logto updatePassword for Logto users', async () => {
      userRepository.findById.mockResolvedValue(mockUser);
      userRepository.hasIdentityProvider.mockResolvedValue(true);

      await service.changePassword('user-uuid-1', {
        oldPassword: 'old-pass',
        newPassword: 'new-pass',
      });

      expect(logtoService.updatePassword).toHaveBeenCalledWith(
        'logto-at-1',
        'old-pass',
        'new-pass',
      );
      expect(userRepository.updatePassword).not.toHaveBeenCalled();
    });

    it('routes domestic migrated sessions to Logto even before a new identity is bound', async () => {
      userRepository.findById.mockResolvedValue(mockUser);
      userRepository.hasIdentityProvider.mockResolvedValue(false);
      runtimeConfig.isDomestic.mockResolvedValue(true);
      await service.changePassword('user-uuid-1', { oldPassword: 'password123', newPassword: 'newpassword123' });
      expect(logtoService.updatePassword).toHaveBeenCalled();
      expect(userRepository.updatePassword).not.toHaveBeenCalled();
    });

    it('rejects Logto user when token is missing', async () => {
      userRepository.findById.mockResolvedValue(mockUser);
      userRepository.hasIdentityProvider.mockResolvedValue(true);
      logtoService.getUserAccessToken.mockResolvedValueOnce(null);

      await expect(
        service.changePassword('user-uuid-1', {
          oldPassword: 'old-pass',
          newPassword: 'new-pass',
        }),
      ).rejects.toThrow('登录态已过期');
    });
  });

  describe('changePhone', () => {
    it('claims matching invitations after Logto verifies and persists the new phone', async () => {
      const current = { ...mockUser, phone: '13700137000' };
      const updated = { ...current, phone: '13800138000' };
      userRepository.findById.mockResolvedValue(current);
      userRepository.findByPhone.mockResolvedValue(null);
      userRepository.updatePhone.mockResolvedValue(updated);

      await service.changePhone('user-uuid-1', {
        currentCode: '123456',
        newPhone: '13800138000',
        newCode: '654321',
      });

      expect(logtoService.updatePhoneByCurrentVerify).toHaveBeenCalledWith(
        'logto-at-1',
        '13700137000',
        '123456',
        '13800138000',
        '654321',
      );
      expect(tenantService.acceptPendingInvitesForUser).toHaveBeenCalledWith(
        updated,
        { phone: '13800138000' },
      );
    });
  });

  describe('deleteAccount', () => {
    it('deletes Logto account before local soft delete', async () => {
      userRepository.findById.mockResolvedValue({ ...mockUser, phone: '13800138000' });
      const deleted = {
        ...mockUser,
        phone: 'deleted:user-uuid-1',
        email: 'deleted:user-uuid-1',
        isActive: false,
        deletedAt: new Date('2026-10-12T00:00:00.000Z'),
      };
      userRepository.softDeleteUser.mockResolvedValue(deleted);

      await expect(
        service.deleteAccount('user-uuid-1', { code: '123456' }),
      ).resolves.not.toThrow();

      expect(logtoService.deleteAccountByPhoneCode).toHaveBeenCalledWith(
        'logto-at-1',
        '13800138000',
        '123456',
      );
      expect(userRepository.softDeleteUser).toHaveBeenCalledWith('user-uuid-1', expect.any(Object));
      expect(userMirrorOutbox.enqueueWithTx).toHaveBeenCalledWith(
        expect.any(Object),
        deleted,
        'user.deleted',
      );
      expect(
        logtoService.deleteAccountByPhoneCode.mock.invocationCallOrder[0],
      ).toBeLessThan(userRepository.softDeleteUser.mock.invocationCallOrder[0]);
    });

    it('does not soft delete locally if Logto deletion fails', async () => {
      userRepository.findById.mockResolvedValue({ ...mockUser, phone: '13800138000' });
      logtoService.deleteAccountByPhoneCode.mockRejectedValueOnce(
        new BadRequestException('验证码错误或已过期'),
      );

      await expect(
        service.deleteAccount('user-uuid-1', { code: '000000' }),
      ).rejects.toThrow(BadRequestException);

      expect(userRepository.softDeleteUser).not.toHaveBeenCalled();
    });
  });

  describe('sendSecuritySms', () => {
    it('sends an owner-transfer challenge bound to the current owner', async () => {
      userRepository.findById.mockResolvedValue({ ...mockUser, phone: '13800138000' });

      await expect(
        service.sendSecuritySms('user-uuid-1', { scene: 'transfer-enterprise-owner' }),
      ).resolves.toBeUndefined();

      expect(logtoService.sendOwnerTransferSms).toHaveBeenCalledWith('user-uuid-1', '13800138000');
      expect(logtoService.sendBindPhoneSms).not.toHaveBeenCalled();
      expect(logtoService.sendUnbindPhoneSms).not.toHaveBeenCalled();
    });
  });
  describe('email account security', () => {
    const emailUser = { ...mockUser, phone: null, email: 'owned@example.com' };

    it.each([
      ['reset-password', 'sendResetPasswordEmail'],
      ['delete-account', 'sendDeleteAccountEmail'],
      ['bind-phone-current', 'sendPhoneBindingEmail'],
    ] as const)('sends %s verification to the owned email with its cached subject', async (scene, method) => {
      userRepository.findById.mockResolvedValue(emailUser);
      await service.sendSecurityEmailCode(emailUser.id, { scene });
      if (scene === 'reset-password') expect(logtoService[method]).toHaveBeenCalledWith(emailUser.email, 'logto-at-1');
      else expect(logtoService[method]).toHaveBeenCalledWith('logto-at-1', emailUser.email);
    });

    it('changes the Logto password through email proof without a phone or local bcrypt write', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      await service.resetLoginPasswordBySms(emailUser.id, { channel: 'email', code: '123456', newPassword: 'Password123!' });
      expect(logtoService.resetPasswordByEmail).toHaveBeenCalledWith(emailUser.email, '123456', 'Password123!', 'logto-at-1');
      expect(logtoService.resetPasswordBySms).not.toHaveBeenCalled();
      expect(userRepository.updatePassword).not.toHaveBeenCalled();
    });

    it('binds the first phone only after current email and new phone verification', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      userRepository.findByPhone.mockResolvedValue(null);
      userRepository.updatePhone.mockResolvedValue({ ...emailUser, phone: '13800138000' });
      await service.changePhone(emailUser.id, { currentCode: '123456', newPhone: '13800138000', newCode: '654321' });
      expect(logtoService.bindPhoneByEmailVerify).toHaveBeenCalledWith('logto-at-1', emailUser.email, '123456', '13800138000', '654321');
      expect(logtoService.updatePhoneByCurrentVerify).not.toHaveBeenCalled();
      expect(userRepository.updatePhone).toHaveBeenCalledWith(emailUser.id, '13800138000');
    });

    it('refuses an occupied new phone before updating either store', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      userRepository.findByPhone.mockResolvedValue({ id: 'other-user' });
      await expect(service.changePhone(emailUser.id, { currentCode: '123456', newPhone: '13800138000', newCode: '654321' })).rejects.toThrow('其他账号');
      expect(logtoService.bindPhoneByEmailVerify).not.toHaveBeenCalled();
      expect(userRepository.updatePhone).not.toHaveBeenCalled();
    });

    it('deletes an email account with email proof while preserving the transactional deletion mirror', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      userRepository.softDeleteUser.mockResolvedValue({ ...emailUser, isActive: false });
      await service.deleteAccount(emailUser.id, { channel: 'email', code: '123456' });
      expect(logtoService.deleteAccountByEmailCode).toHaveBeenCalledWith('logto-at-1', emailUser.email, '123456');
      expect(logtoService.deleteAccountByPhoneCode).not.toHaveBeenCalled();
      expect(userRepository.revokeAllApiKeys).toHaveBeenCalledWith(emailUser.id);
      expect(userRepository.softDeleteUser).toHaveBeenCalled();
      expect(userMirrorOutbox.enqueueWithTx).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: emailUser.id, isActive: false }), 'user.deleted');
    });

    it('keeps enterprise-owner deletion restrictions for email accounts', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      userRepository.findSoleOwnedNonPersonalTenants.mockResolvedValue([{ name: 'Owned enterprise' }]);
      await expect(service.deleteAccount(emailUser.id, { channel: 'email', code: '123456' })).rejects.toThrow('唯一拥有者');
      expect(logtoService.deleteAccountByEmailCode).not.toHaveBeenCalled();
      expect(userRepository.softDeleteUser).not.toHaveBeenCalled();
    });

    it('uses a separate current-email change purpose rather than the unlink purpose', async () => {
      userRepository.findById.mockResolvedValue(emailUser);
      await service.sendSecurityEmailCode(emailUser.id, { scene: 'change-email-current' });
      expect(logtoService.sendCurrentEmailChangeCode).toHaveBeenCalledWith('logto-at-1', emailUser.email);
      expect(logtoService.sendUnbindEmailCode).not.toHaveBeenCalled();
    });
  });

});

describe('UserService.getUsageStats', () => {
  let service: UserService;
  let runtimeConfig: { isDomestic: jest.Mock };
  let userRepository: {
    findById: jest.Mock;
    updateProfile: jest.Mock;
    updatePassword: jest.Mock;
    listApiKeyIdsOfUser: jest.Mock;
  };
  let billingClient: { getApiKeyUsageStats: jest.Mock };

  beforeEach(async () => {
    userRepository = {
      findById: jest.fn(),
      updateProfile: jest.fn(),
      updatePassword: jest.fn(),
      listApiKeyIdsOfUser: jest.fn(),
    };
    billingClient = {
      getApiKeyUsageStats: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: UserRepository, useValue: userRepository },
        { provide: BillingUsageClient, useValue: billingClient },
        {
          provide: AuthService,
          useValue: {
            sanitizeUser: jest.fn().mockReturnValue(sanitizedUser),
          },
        },
        { provide: LogtoService, useValue: {} },
        { provide: RuntimeConfigService, useValue: { isDomestic: jest.fn().mockResolvedValue(false) } },
        {
          provide: PrismaService,
          useValue: { $transaction: jest.fn() },
        },
        {
          provide: UserMirrorOutboxService,
          useValue: { enqueueWithTx: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('returns zero-stats when user has no api keys', async () => {
    userRepository.listApiKeyIdsOfUser = jest.fn().mockResolvedValue([]);
    const r = await service.getUsageStats('u1', 7, 'tenant-1');
    expect(r).toEqual({
      totalTokens: 0,
      totalCostUsd: 0,
      totalCostCents: 0,
      totalRequests: 0,
      dailyUsage: [],
      modelUsage: [],
    });
  });

  it('aggregates totals, model usage, daily usage across user api keys', async () => {
    userRepository.listApiKeyIdsOfUser = jest.fn().mockResolvedValue(['k1', 'k2']);
    billingClient.getApiKeyUsageStats.mockResolvedValue({
      totalTokens: 5000,
      totalCostUsd: 1.23,
      totalCostCents: 123,
      totalRequests: 42,
      modelUsage: [{ model: 'gpt-4', tokens: 3000 }],
      dailyUsage: [{ date: '2026-04-17', tokens: 500, cost: 12 }],
    });

    const r = await service.getUsageStats('u1', 7, 'tenant-1');

    expect(userRepository.listApiKeyIdsOfUser).toHaveBeenCalledWith('u1', 'tenant-1');
    expect(billingClient.getApiKeyUsageStats).toHaveBeenCalledWith({
      apiKeyIds: ['k1', 'k2'],
      tenantId: 'tenant-1',
      cutoff: expect.any(Date),
    });
    expect(r.totalTokens).toBe(5000);
    expect(r.totalCostUsd).toBe(1.23);
    expect(r.totalCostCents).toBe(123);
    expect(r.modelUsage).toEqual([{ model: 'gpt-4', tokens: 3000 }]);
    expect(r.dailyUsage[0].date).toBe('2026-04-17');
  });

  it('clamps days to 1 when caller passes zero/negative', async () => {
    userRepository.listApiKeyIdsOfUser = jest.fn().mockResolvedValue(['k1']);
    billingClient.getApiKeyUsageStats.mockResolvedValue({
      totalTokens: 0,
      totalCostUsd: 0,
      totalCostCents: 0,
      totalRequests: 0,
      modelUsage: [],
      dailyUsage: [],
    });
    const before = Date.now();
    await service.getUsageStats('u1', 0, 'tenant-1');
    const after = Date.now();
    // Cutoff should be roughly (now - 1 day), with days clamped to 1
    const cutoff = billingClient.getApiKeyUsageStats.mock.calls[0][0].cutoff as Date;
    expect(cutoff.getTime()).toBeGreaterThanOrEqual(before - 86_400_000 - 1000);
    expect(cutoff.getTime()).toBeLessThanOrEqual(after - 86_400_000 + 1000);
  });
});
