import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole, VerificationStatus, VerificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface Auth0LoginProfile {
  email?: string;
  emailVerified?: boolean;
  connection?: string | null;
  identityProvider?: string | null;
  organizationId?: string | null;
}

export interface Auth0AutoLinkDecision {
  allowed: boolean;
  reason?: string;
}

@Injectable()
export class Auth0AccountLinkPolicyService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async canAutoLinkExistingUser(input: {
    user: { id: string; role: string };
    profile: Auth0LoginProfile;
  }): Promise<Auth0AutoLinkDecision> {
    if (!this.booleanConfig('AUTH0_EMAIL_AUTO_LINK_ENABLED', false)) {
      return this.deny('email_auto_link_disabled');
    }

    if (!input.profile.email || input.profile.emailVerified !== true) {
      return this.deny('email_not_verified');
    }

    const connection = this.normalize(input.profile.connection ?? input.profile.identityProvider);
    if (!connection) {
      return this.deny('connection_missing');
    }

    const allowedConnections = this.configSet('AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS');
    if (allowedConnections.size === 0) {
      return this.deny('connection_allowlist_empty');
    }
    if (!allowedConnections.has(connection)) {
      return this.deny('connection_not_allowed');
    }

    const allowedDomains = this.configSet('AUTH0_EMAIL_AUTO_LINK_ALLOWED_DOMAINS');
    if (allowedDomains.size > 0 && !allowedDomains.has(this.emailDomain(input.profile.email))) {
      return this.deny('email_domain_not_allowed');
    }

    if (
      this.booleanConfig('AUTH0_EMAIL_AUTO_LINK_BLOCK_HIGH_VALUE_ACCOUNTS', true) &&
      (await this.isHighValueAccount(input.user))
    ) {
      return this.deny('high_value_account_requires_explicit_link');
    }

    return { allowed: true };
  }

  private async isHighValueAccount(user: { id: string; role: string }): Promise<boolean> {
    if (user.role === UserRole.ADMIN) return true;

    const enterpriseVerification = await this.prisma.userVerification.findFirst({
      where: {
        userId: user.id,
        type: VerificationType.ENTERPRISE,
        status: VerificationStatus.VERIFIED,
        // ⚠️ 只看活行（评审 P1）：已把企业转出的用户不该继续被判为高价值账户。
        releasedAt: null,
      },
      select: { id: true },
    });
    if (enterpriseVerification) return true;

    const ownedWorkspaceTenant = await this.prisma.tenant.findFirst({
      where: {
        ownerUserId: user.id,
        type: { not: 'personal' },
        status: 'active',
        deletedAt: null,
      },
      select: { id: true },
    });
    return Boolean(ownedWorkspaceTenant);
  }

  private booleanConfig(key: string, defaultValue: boolean): boolean {
    const value = this.config.get<string>(key);
    if (value === undefined || value === null || value.trim() === '') return defaultValue;
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase());
  }

  private configSet(key: string): Set<string> {
    return new Set(
      (this.config.get<string>(key) ?? '')
        .split(',')
        .map((value) => this.normalize(value))
        .filter((value): value is string => Boolean(value)),
    );
  }

  private normalize(value?: string | null): string | null {
    const normalized = value?.trim().toLowerCase();
    return normalized || null;
  }

  private emailDomain(email: string): string {
    return email.split('@').pop()?.trim().toLowerCase() || '';
  }

  private deny(reason: string): Auth0AutoLinkDecision {
    return { allowed: false, reason };
  }
}
