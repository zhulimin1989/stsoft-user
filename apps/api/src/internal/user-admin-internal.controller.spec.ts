import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY,
  FORWARDED_ADMIN_PERMISSION_KEY,
} from './forwarded-admin-permission.decorator';
import { ForwardedAdminPermissionGuard } from './forwarded-admin-permission.guard';
import { InternalTokenGuard } from './internal-token.guard';
import { UserAdminInternalController } from './user-admin-internal.controller';

type MockReply = {
  header: jest.MockedFunction<(name: string, value: string) => MockReply>;
  send: jest.MockedFunction<(body: Buffer) => Promise<void>>;
};

describe('UserAdminInternalController', () => {
  function buildController() {
    const runtimeConfig = {
      applyDeploymentConfig: jest.fn().mockImplementation(async (value) => value),
    };
    const verificationService = {
      assertCanPurchaseLegacy: jest.fn().mockResolvedValue(undefined),
      assertCanPurchase: jest.fn().mockResolvedValue(undefined),
      getLocalStatus: jest.fn().mockResolvedValue([]),
      getEnterpriseLicenseFile: jest.fn().mockResolvedValue({
        body: Buffer.from('license'),
        contentType: 'image/png',
        filename: '营业执照.png',
        size: 7,
      }),
    };
    const userAdmin = {};
    const billingAccount = {
      adjustBalance: jest.fn().mockResolvedValue({ id: 'tx-1' }),
    };
    const announcements = {
      replaceAll: jest.fn().mockResolvedValue({ count: 0 }),
    };
    const controller = new UserAdminInternalController(
      runtimeConfig as never,
      verificationService as never,
      userAdmin as never,
      billingAccount as never,
      announcements as never,
    );
    return { controller, runtimeConfig, verificationService, userAdmin, billingAccount, announcements };
  }

  it('keeps the v1 purchase eligibility assertion bodyless and personal-only', async () => {
    const { controller, verificationService } = buildController();

    await expect(controller.assertUserCanPurchase('user-1')).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { allowed: true },
    });

    expect(verificationService.assertCanPurchaseLegacy).toHaveBeenCalledWith('user-1');
    expect(verificationService.assertCanPurchase).not.toHaveBeenCalled();
  });

  it('forwards tenantId through the v2 purchase eligibility assertion', async () => {
    const { controller, verificationService } = buildController();

    await expect(controller.assertUserCanPurchaseV2('user-1', {
      tenantId: 'tenant-enterprise-1',
    })).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { allowed: true },
    });

    expect(verificationService.assertCanPurchase).toHaveBeenCalledWith('user-1', {
      tenantId: 'tenant-enterprise-1',
    });
    expect(verificationService.assertCanPurchaseLegacy).not.toHaveBeenCalled();
  });

  it('requires a non-blank tenantId for v2 purchase eligibility assertions', async () => {
    const { controller, verificationService } = buildController();

    await expect(controller.assertUserCanPurchaseV2('user-1', {
      tenantId: '   ',
    })).rejects.toThrow(
      'tenantId 不能为空',
    );
    expect(verificationService.assertCanPurchase).not.toHaveBeenCalled();
  });

  it('uses the signed admin context as the mutation actor instead of body.performedBy', async () => {
    const { controller, userAdmin } = buildController();
    (userAdmin as any).createUser = jest.fn().mockResolvedValue({ id: 'user-1' });

    await expect(controller.createUser(
      { email: 'u@example.com', performedBy: 'spoofed-admin' } as any,
      { adminContext: { adminId: 'admin-1' } } as any,
    )).resolves.toEqual({
      code: 0,
      message: '身份已创建',
      data: { id: 'user-1' },
    });

    expect((userAdmin as any).createUser).toHaveBeenCalledWith(
      { email: 'u@example.com' },
      'admin-1',
    );
  });

  it('forwards admin balance adjustments to billing with the original idempotency key', async () => {
    const { controller, userAdmin, billingAccount } = buildController();
    (userAdmin as any).getUser = jest.fn().mockResolvedValue({
      id: 'user-1',
      email: 'u@example.com',
      phone: null,
      nickname: 'User',
      isActive: true,
    });

    await expect(controller.adjustBalance('user-1', {
      amountCents: 1000,
      description: ' manual ',
      idempotencyKey: 'adjust-key-1',
    })).resolves.toEqual({
      code: 0,
      message: '调额成功',
      data: { id: 'tx-1' },
    });

    expect((billingAccount as any).adjustBalance).toHaveBeenCalledWith('user-1', {
      amountCents: 1000,
      description: 'manual',
      idempotencyKey: 'adjust-key-1',
      user: {
        id: 'user-1',
        email: 'u@example.com',
        phone: null,
        nickname: 'User',
        isActive: true,
      },
    });
  });

  it('returns user stats for admin dashboard usage', async () => {
    const { controller, userAdmin } = buildController();
    (userAdmin as any).getUserStats = jest.fn().mockResolvedValue({
      totalUsers: 42,
      todayNewUsers: 3,
      trends: { sevenDays: [], month: [], year: [] },
    });

    await expect(controller.getUserStats()).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: {
        totalUsers: 42,
        todayNewUsers: 3,
        trends: { sevenDays: [], month: [], year: [] },
      },
    });
  });

  it('proxies enterprise license file content for admin review', async () => {
    const { controller, verificationService } = buildController();
    let reply: MockReply;
    reply = {
      header: jest.fn((_name: string, _value: string) => reply),
      send: jest.fn(async (_body: Buffer) => undefined),
    };

    await controller.getEnterpriseLicenseFile('verification-1', reply as never);

    expect(verificationService.getEnterpriseLicenseFile).toHaveBeenCalledWith('verification-1');
    expect(reply.header).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(reply.header).toHaveBeenCalledWith('Content-Length', '7');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(reply.header).toHaveBeenCalledWith(
      'Content-Disposition',
      expect.stringContaining("filename*=UTF-8''%E8%90%A5%E4%B8%9A%E6%89%A7%E7%85%A7.png"),
    );
    expect(reply.send).toHaveBeenCalledWith(Buffer.from('license'));
  });

  it('registers internal token and forwarded admin permission guards at controller level', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, UserAdminInternalController) ?? [];

    expect(guards).toEqual([InternalTokenGuard, ForwardedAdminPermissionGuard]);
  });

  it('declares forwarded admin permissions for every internal admin handler', () => {
    const prototype = UserAdminInternalController.prototype;
    const permissionsOf = (method: keyof UserAdminInternalController) =>
      Reflect.getMetadata(FORWARDED_ADMIN_PERMISSION_KEY, prototype[method]);
    const noPermissionRequired = (method: keyof UserAdminInternalController) =>
      Reflect.getMetadata(FORWARDED_ADMIN_NO_PERMISSION_REQUIRED_KEY, prototype[method]);

    const userReadMethods: Array<keyof UserAdminInternalController> = [
      'getContactsByIds',
      'listUsers',
      'searchUsers',
      'getUserOverview',
      'getUserSubscriptions',
      'getUserApiKeys',
      'getUserAuditLogs',
      'getUser',
    ];
    const subscriptionReadMethods: Array<keyof UserAdminInternalController> = [
      'resolveSubscriptionIdentityTargets',
    ];
    const apiKeyReadMethods: Array<keyof UserAdminInternalController> = ['listApiKeys'];
    const verificationReadMethods: Array<keyof UserAdminInternalController> = ['getUserVerifications'];
    const enterpriseReadMethods: Array<keyof UserAdminInternalController> = [
      'listEnterpriseOnboardingApplications',
      'getEnterpriseOnboardingApplication',
    ];
    // 企业审核 / 敏感凭证签发收紧到 admin.page.enterprise_accounts.review（v5.6/v5.7 权限收紧）。
    const reviewMethods: Array<keyof UserAdminInternalController> = [
      'getEnterpriseLicenseUrl',
      'getEnterpriseLicenseFile',
      'getEnterprisePaymentProofUrl',
      'reviewEnterpriseVerification',
    ];
    const userManageMethods: Array<keyof UserAdminInternalController> = [
      'createUser',
      'updateUser',
      'toggleUserStatus',
      'adjustBalance',
      'resetUserPassword',
      'banUser',
      'unbanUser',
    ];
    const apiKeyManageMethods: Array<keyof UserAdminInternalController> = [
      'updateApiKeyStatus',
      'revokeApiKey',
    ];
    const enterpriseManageMethods: Array<keyof UserAdminInternalController> = [
      'retryEnterpriseProvisioning',
    ];
    const systemMethods: Array<keyof UserAdminInternalController> = [
      'redriveApiKeyProvisioningJob',
      'redriveOnboardingProvisioningJob',
      'redriveUserMirrorJob',
      'backfillUsers',
      'syncDeploymentConfig',
    ];
    const noPermissionMethods: Array<keyof UserAdminInternalController> = [
      'assertUserCanPurchase',
      'assertUserCanPurchaseV2',
      'findFinanceUserIdsByContact',
      'getFinanceContactsByIds',
    ];
    const announcementMethods: Array<keyof UserAdminInternalController> = [
      'syncPortalAnnouncements',
    ];
    const announcementReadMethods: Array<keyof UserAdminInternalController> = [
      'getPortalAnnouncementReadCounts',
    ];
    const declaredMethods = [
      ...userReadMethods,
      ...subscriptionReadMethods,
      ...apiKeyReadMethods,
      ...verificationReadMethods,
      ...enterpriseReadMethods,
      ...reviewMethods,
      ...userManageMethods,
      ...apiKeyManageMethods,
      ...enterpriseManageMethods,
      ...systemMethods,
      ...noPermissionMethods,
      ...announcementMethods,
      ...announcementReadMethods,
      'getUserStats',
    ].sort();
    const controllerMethods = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .sort();

    for (const method of userReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.users.view']);
    }
    for (const method of subscriptionReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.subscription_accounts.view']);
    }
    for (const method of apiKeyReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.api_keys.view']);
    }
    for (const method of verificationReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.data.user_verifications.view']);
    }
    for (const method of enterpriseReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.enterprise_accounts.view']);
    }
    expect(permissionsOf('getUserStats')).toEqual(['admin.page.dashboard.view']);
    for (const method of reviewMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.enterprise_accounts.review']);
    }
    for (const method of userManageMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.users.manage']);
    }
    for (const method of apiKeyManageMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.api_keys.manage']);
    }
    for (const method of enterpriseManageMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.enterprise_accounts.manage']);
    }
    for (const method of systemMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.system_config.manage']);
    }
    for (const method of noPermissionMethods) {
      expect(noPermissionRequired(method)).toBe(true);
      expect(permissionsOf(method)).toBeUndefined();
    }
    for (const method of announcementMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.announcements.manage']);
    }
    for (const method of announcementReadMethods) {
      expect(permissionsOf(method)).toEqual(['admin.page.announcements.view']);
    }
    expect(controllerMethods).toEqual(declaredMethods);
  });

  it('applies one versioned deployment snapshot atomically', async () => {
    const { controller, runtimeConfig } = buildController();
    const snapshot = {
      version: '7',
      region: 'domestic',
      provider: 'logto',
      currency: 'cny',
      defaultLanguage: 'zh',
      oauth: { logtoAppHost: 'https://example.logto.cn' },
    };

    await expect(controller.syncDeploymentConfig(snapshot)).resolves.toEqual({
      code: 0,
      message: '部署配置已同步',
      data: snapshot,
    });
    expect(runtimeConfig.applyDeploymentConfig).toHaveBeenCalledWith(snapshot);
  });

  it('returns announcement read counts through the forwarded view permission', async () => {
    const { controller, announcements } = buildController();
    (announcements as any).readCounts = jest.fn().mockResolvedValue({
      items: [{ id: 'announcement-1', readCount: 3 }],
    });

    await expect(controller.getPortalAnnouncementReadCounts({ ids: ['announcement-1'] })).resolves.toEqual({
      code: 0,
      message: 'ok',
      data: { items: [{ id: 'announcement-1', readCount: 3 }] },
    });
    expect((announcements as any).readCounts).toHaveBeenCalledWith(['announcement-1']);
    await expect(controller.getPortalAnnouncementReadCounts({ ids: [23] as any })).rejects.toThrow(
      'ids 必须是字符串数组',
    );
    await expect(controller.getPortalAnnouncementReadCounts({ ids: Array(201).fill('id') })).rejects.toThrow(
      '公告 id 数量不能超过 200',
    );
  });
});
