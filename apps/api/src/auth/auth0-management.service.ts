import { ConflictException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

type Auth0CreateUserResponse = {
  user_id: string;
  email: string;
};

@Injectable()
export class Auth0ManagementService {
  private readonly logger = new Logger(Auth0ManagementService.name);
  private readonly domain: string;
  private readonly audience: string;
  private readonly applicationClientId: string;
  private readonly managementClientId: string;
  private readonly managementClientSecret: string;
  private readonly databaseConnection: string;
  private cachedToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly config: ConfigService) {
    this.domain = this.config.get<string>('AUTH0_DOMAIN') || '';
    this.audience = this.config.get<string>('AUTH0_AUDIENCE') || '';
    this.applicationClientId = this.config.get<string>('AUTH0_CLIENT_ID') || '';
    this.managementClientId = this.config.get<string>('AUTH0_MANAGEMENT_CLIENT_ID') || '';
    this.managementClientSecret = this.config.get<string>('AUTH0_MANAGEMENT_CLIENT_SECRET') || '';
    this.databaseConnection = this.config.get<string>('AUTH0_DB_CONNECTION') || 'Username-Password-Authentication';
  }

  isConfigured(): boolean {
    return Boolean(
      this.domain &&
      this.audience &&
      this.applicationClientId &&
      this.managementClientId &&
      this.managementClientSecret &&
      this.databaseConnection,
    );
  }

  async inviteUser(input: { email: string; nickname?: string }): Promise<{ userId?: string; email: string }> {
    this.assertConfigured();

    const placeholderPassword = `${crypto.randomBytes(18).toString('base64url')}Aa1!`;
    const auth0User = await this.createInvitedUser(input, placeholderPassword);

    try {
      await this.authenticationRequest('/dbconnections/change_password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: this.applicationClientId,
          email: input.email,
          connection: this.databaseConnection,
        }),
      }, 'Auth0 邀请邮件发送失败');
    } catch (error) {
      if (auth0User.user_id) {
        await this.safeDeleteUser(auth0User.user_id);
      }
      throw error;
    }

    return {
      userId: auth0User.user_id,
      email: auth0User.email,
    };
  }

  private async createInvitedUser(
    input: { email: string; nickname?: string },
    placeholderPassword: string,
  ): Promise<{ user_id?: string; email: string }> {
    try {
      const managementToken = await this.getManagementToken();
      return await this.managementRequest<Auth0CreateUserResponse>('/api/v2/users', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${managementToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          connection: this.databaseConnection,
          email: input.email,
          nickname: input.nickname || input.email.split('@')[0] || '',
          password: placeholderPassword,
          email_verified: false,
          verify_email: false,
          app_metadata: {
            invited_by_admin: true,
          },
        }),
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        throw new ConflictException('Auth0 中已存在同邮箱账号，请直接通知用户通过 Auth0 登录或找回密码');
      }
      throw error;
    }
  }

  private assertConfigured() {
    if (!this.isConfigured()) {
      throw new InternalServerErrorException('Auth0 管理端配置不完整，无法发送邀请');
    }
  }

  private async getManagementToken(): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 60_000) {
      return this.cachedToken.value;
    }

    const response = await fetch(`https://${this.domain}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'client_credentials',
        client_id: this.managementClientId,
        client_secret: this.managementClientSecret,
        audience: this.audience,
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new InternalServerErrorException(`获取 Auth0 Management Token 失败: ${text}`);
    }

    const payload = await response.json() as { access_token: string; expires_in: number };
    this.cachedToken = {
      value: payload.access_token,
      expiresAt: Date.now() + payload.expires_in * 1000,
    };
    return payload.access_token;
  }

  private async managementRequest<T>(path: string, init: RequestInit): Promise<T> {
    const response = await fetch(`https://${this.domain}${path}`, init);
    if (!response.ok) {
      const text = await response.text();
      if (response.status === 409) {
        throw new ConflictException(text || 'Auth0 用户已存在');
      }
      throw new InternalServerErrorException(`Auth0 Management API 请求失败: ${text}`);
    }
    return response.json() as Promise<T>;
  }

  private async authenticationRequest<T = void>(path: string, init: RequestInit, errorLabel = 'Auth0 请求失败'): Promise<T> {
    const response = await fetch(`https://${this.domain}${path}`, init);
    if (!response.ok) {
      const text = await response.text();
      if (response.status === 409 || response.status === 400) {
        const normalized = text.toLowerCase();
        if (normalized.includes('already exists') || normalized.includes('user exists') || normalized.includes('user already exists')) {
          throw new ConflictException(text || 'Auth0 用户已存在');
        }
      }
      throw new InternalServerErrorException(`${errorLabel}: ${text}`);
    }
    if (response.status === 204) {
      return undefined as T;
    }
    const text = await response.text();
    if (!text) {
      return undefined as T;
    }
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return JSON.parse(text) as T;
    }
    return text as T;
  }

  private async safeDeleteUser(userId: string): Promise<void> {
    try {
      const managementToken = await this.getManagementToken();
      const response = await fetch(`https://${this.domain}/api/v2/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${managementToken}`,
        },
      });
      if (!response.ok) {
        const text = await response.text();
        this.logger.warn(`Failed to rollback Auth0 user ${userId}: ${text}`);
      }
    } catch (error) {
      this.logger.warn(`Failed to rollback Auth0 user ${userId}: ${String(error)}`);
    }
  }
}
