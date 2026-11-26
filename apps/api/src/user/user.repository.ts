import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PhoneLookupService } from '../common/security/phone-lookup.service';

@Injectable()
export class UserRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly phoneLookup: PhoneLookupService,
  ) {}

  async findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findByPhone(phone: string) {
    return this.phoneLookup.findUser(phone);
  }

  async hasIdentityProvider(userId: string, provider: string): Promise<boolean> {
    const count = await this.prisma.userIdentity.count({
      where: { userId, provider },
    });
    return count > 0;
  }

  async updatePhone(id: string, phone: string) {
    return this.prisma.user.update({
      where: { id },
      data: this.phoneLookup.writeData(phone),
    });
  }

  async updateEmail(id: string, email: string | null) {
    return this.prisma.user.update({ where: { id }, data: { email } });
  }

  /**
   * 软删用户：禁用 + 标记删除时间，并把 phone/email/externalId 改脱敏占位以释放唯一约束；
   * 第三方身份绑定保留为 tombstone：若 Logto 侧删除延迟/失败导致同一 sub 再次登录，
   * loginWithLogto 第 1 步会命中停用用户并拒绝，避免注销后被密码登录重新建号。
   */
  async softDeleteUser(
    id: string,
    db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const now = new Date();
    return db.user.update({
      where: { id },
      data: {
        isActive: false,
        deletedAt: now,
        phone: `deleted:${id}`,
        phoneLookupKey: null,
        email: `deleted:${id}`,
        externalId: null,
      },
    });
  }

  async updateProfile(
    id: string,
    data: { nickname?: string; avatar?: string; preferredLanguage?: string | null },
  ) {
    return this.prisma.user.update({ where: { id }, data });
  }

  async updatePassword(id: string, hashedPassword: string) {
    return this.prisma.user.update({
      where: { id },
      data: { password: hashedPassword },
    });
  }

  async listApiKeyIdsOfUser(userId: string, tenantId: string): Promise<string[]> {
    const rows = await this.prisma.apiKey.findMany({
      where: { userId, tenantId },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async findApiKeyByIdAndUser(apiKeyId: string, userId: string, tenantId: string) {
    return this.prisma.apiKey.findFirst({
      where: { id: apiKeyId, userId, tenantId },
    });
  }

  /**
   * 查找用户作为唯一 owner 的非个人工作区。
   * 注销前校验：这些团队在 owner 注销后会成孤儿，必须先转让或解散。
   */
  async findSoleOwnedNonPersonalTenants(userId: string) {
    // 先找到用户是 owner 的所有非个人工作区
    const ownedTenants = await this.prisma.tenant.findMany({
      where: {
        ownerUserId: userId,
        type: { not: 'personal' },
      },
      select: { id: true, name: true },
    });
    if (ownedTenants.length === 0) return [];

    // 筛选出只有当前用户一个 owner 的工作区。
    const result: { id: string; name: string }[] = [];
    for (const t of ownedTenants) {
      const memberCount = await this.prisma.tenantMember.count({
        where: {
          tenantId: t.id,
          role: 'owner',
          userId: { not: userId },
        },
      });
      if (memberCount === 0) {
        result.push(t);
      }
    }
    return result;
  }

  /** 吊销用户所有 API Key（注销前调用）。 */
  async revokeAllApiKeys(userId: string) {
    await this.prisma.apiKey.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false },
    });
  }

  async findCreditTransactionItems(where: {
    userId: string;
    type: 'CONSUME';
    totalTokens: { not: null };
    modelName?: string;
    createdAt?: { gte?: Date; lt?: Date };
  }) {
    void where;
    return [];
  }

  async countCreditTransactionItems(where: {
    userId: string;
    type: 'CONSUME';
    totalTokens: { not: null };
    modelName?: string;
    createdAt?: { gte?: Date; lt?: Date };
  }) {
    void where;
    return 0;
  }
}
