import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

/** Logto 里还没有这个账号。本地已有用户时，登录接口应引导重设密码，而不是当成密码错误。 */
export class LogtoAccountNotFoundError extends BadRequestException {
  constructor() {
    super({ code: 'LOGTO_ACCOUNT_NOT_FOUND', message: '账号或密码错误' });
  }
}
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { ErrorCode, normalizeMainlandPhone } from '@ruidong/shared';
import { RedisService } from '../redis/redis.service';
import { RuntimeConfigService } from '../runtime-config/runtime-config.service';

export { normalizeMainlandPhone } from '@ruidong/shared';

export interface LogtoIdentity {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  phone?: string;
  phoneVerified?: boolean;
}

export interface LogtoLoginResult {
  identity: LogtoIdentity;
  /** 仅在后端 Redis 中保存的用户定位标识，不是浏览器 Bearer 凭据。 */
  accessToken: string;
  expiresIn?: number;
}

export function normalizeMainlandCountryCode(value: unknown): '+86' {
  const code = trimmed(value);
  if (!code || code === '86' || code === '+86') return '+86';
  throw new BadRequestException('仅支持中国大陆手机号');
}

type CodePurpose = 'login' | 'register' | 'reset-password' | 'phone-current' | 'phone-new'
  | 'phone-bind-current' | 'delete-account' | 'email-bind' | 'email-unbind'
  | 'email-change-current' | 'email-change-new' | 'owner-transfer';
type CodeContext = { purpose: CodePurpose; actor: string };

type LogtoUser = {
  id: string;
  primaryPhone?: string | null;
  primaryEmail?: string | null;
  name?: string | null;
  username?: string | null;
  avatar?: string | null;
};

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 海外 OIDC 回调换出的身份。connection 沿用 Auth0 的命名，供邮箱自动关联策略复用同一份白名单。 */
export interface LogtoOverseasIdentity {
  sub: string;
  email?: string;
  emailVerified: boolean;
  connection: string;
}

/** Logto 社交连接器 target → Auth0 connection 名（AUTH0_EMAIL_AUTO_LINK_ALLOWED_CONNECTIONS 用的是后者）。 */
const SOCIAL_TARGET_TO_CONNECTION: Record<string, string> = {
  google: 'google-oauth2',
  github: 'github',
};
export const LOGTO_PASSWORD_CONNECTION = 'Username-Password-Authentication';

@Injectable()
export class LogtoService {
  private readonly logger = new Logger(LogtoService.name);
  private cachedToken: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly runtimeConfig?: RuntimeConfigService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  identityProvider(): 'logto' {
    return 'logto';
  }

  /** 报错文案：国内中文，海外英文（海外前端整站英文）。 */
  private t(zh: string, en: string): string {
    return this.currentRegion() === 'overseas' ? en : zh;
  }

  async isEnabled(): Promise<boolean> {
    return Boolean(this.m2mAppId() && this.m2mAppSecret() && await this.endpoint());
  }

  async cacheUserAccessToken(userId: string, accessToken: string, expiresIn?: number): Promise<void> {
    this.logtoUserIdFromToken(accessToken);
    if (!this.redis) throw new BadRequestException('登录会话存储未配置');
    await this.redis.set(`logto:subject:${userId}`, accessToken, 'EX', expiresIn ?? 14 * 24 * 3600);
  }

  async getUserAccessToken(userId: string): Promise<string | null> {
    return this.redis ? this.redis.get(`logto:subject:${userId}`) : null;
  }

  async clearUserAccessToken(userId: string): Promise<void> {
    await this.redis?.del(`logto:subject:${userId}`);
  }

  async assertSessionApplicationAccess(localUserId: string): Promise<void> {
    const marker = await this.getUserAccessToken(localUserId);
    if (!marker) throw new UnauthorizedException('登录服务已更新，请重新登录');
    await this.assertApplicationAccess(this.logtoUserIdFromToken(marker));
  }

  /** Management API 验密/验码不执行应用规则，签发或续期平台会话前必须独立检查。 */
  async assertApplicationAccess(userId: string): Promise<void> {
    const appId = await this.appId();
    if (!appId) throw new ServiceUnavailableException('Logto 应用未配置');
    const app = await this.managementApi('GET', `/applications/${encodeURIComponent(appId)}`);
    const user = await this.managementApi('GET', `/users/${encodeURIComponent(userId)}`);
    if (!app.ok || typeof app.json?.appLevelAccessControlEnabled !== 'boolean'
      || !user.ok || typeof user.json?.isSuspended !== 'boolean') {
      throw new ServiceUnavailableException('暂时无法确认应用访问权限，请稍后重试');
    }
    if (user.json.isSuspended) throw new ForbiddenException('账号已停用');
    if (!app.json.appLevelAccessControlEnabled) return;
    const response = await this.managementApi('GET', `/applications/${encodeURIComponent(appId)}/access-control`);
    const rules = response.json;
    if (!response.ok || !rules || !['userIds', 'userRoleIds', 'organizationIds', 'organizationRoleRules']
      .every((key) => Array.isArray(rules[key]))) {
      throw new ServiceUnavailableException('暂时无法确认应用访问权限，请稍后重试');
    }
    if (rules.userIds.includes(userId)) return;
    if (rules.userRoleIds.length) {
      const roles = await this.readAccessEntities(`/users/${encodeURIComponent(userId)}/roles`);
      if (roles.some((role) => rules.userRoleIds.includes(role.id))) return;
    }
    if (rules.organizationIds.length || rules.organizationRoleRules.length) {
      // 该接口返回全部组织，不支持分页；角色接口则必须遍历所有页。
      const organizations = await this.readAccessEntities(`/users/${encodeURIComponent(userId)}/organizations`, false);
      const memberships = new Set(organizations.map((organization) => organization.id));
      if (rules.organizationIds.some((id: string) => memberships.has(id))) return;
      for (const rule of rules.organizationRoleRules) {
        if (typeof rule.organizationId !== 'string' || !Array.isArray(rule.organizationRoleIds)) {
          throw new ServiceUnavailableException('应用组织访问规则无效');
        }
        if (!memberships.has(rule.organizationId)) continue;
        const roles = await this.readAccessEntities(`/organizations/${encodeURIComponent(rule.organizationId)}/users/${encodeURIComponent(userId)}/roles`);
        if (roles.some((role) => rule.organizationRoleIds.includes(role.id))) return;
      }
    }
    throw new ForbiddenException('当前账号无权访问此应用');
  }

  private async readAccessEntities(path: string, paginated = true): Promise<Array<{ id: string }>> {
    const entities: Array<{ id: string }> = [];
    for (let page = 1; ; page += 1) {
      const res = await this.managementApi('GET', paginated ? `${path}?page=${page}&page_size=100` : path);
      if (!res.ok || !Array.isArray(res.json) || !res.json.every((item: any) => typeof item?.id === 'string')) {
        throw new ServiceUnavailableException('暂时无法确认应用访问权限，请稍后重试');
      }
      entities.push(...res.json);
      if (!paginated || res.json.length < 100) return entities;
    }
  }

  async exchangeCode(code: string): Promise<LogtoLoginResult> {
    const appId = await this.appId();
    const appSecret = this.appSecret();
    const redirectUri = this.redirectUri();
    if (!appId || !appSecret || !redirectUri) {
      throw new BadRequestException('Logto OIDC 未配置');
    }
    const tokenRes = await fetch(`${await this.endpoint()}/oidc/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: appId,
        client_secret: appSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tokenJson = await this.readJson(tokenRes);
    const accessToken = trimmed(tokenJson?.access_token);
    if (!tokenRes.ok || !accessToken) {
      this.logger.warn(`Logto 授权码交换失败: ${JSON.stringify(tokenJson)}`);
      throw new BadRequestException('Logto 授权码交换失败');
    }
    const infoRes = await fetch(`${await this.endpoint()}/oidc/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const info = await this.readJson(infoRes);
    if (!infoRes.ok || !trimmed(info?.sub)) {
      throw new BadRequestException('Logto 用户身份获取失败');
    }
    const phone = normalizeMainlandPhone(info?.phone_number) ?? undefined;
    return {
      identity: {
        sub: String(info?.sub || ''),
        email: trimmed(info?.email)?.toLowerCase(),
        emailVerified: info?.email_verified === true,
        phone,
        phoneVerified: info?.phone_number_verified === true && Boolean(phone),
      },
      accessToken: `logto:${info.sub}`,
      expiresIn: 14 * 24 * 3600,
    };
  }

  async sendLoginSms(phone: string, phoneCountryCode?: string): Promise<void> {
    await this.sendPhoneCode(phone, { purpose: 'login', actor: '' }, phoneCountryCode);
  }

  async sendUnbindPhoneSms(accessToken: string, phone: string, phoneCountryCode?: string): Promise<void> {
    await this.sendPhoneCode(phone, this.codeContext('phone-current', accessToken), phoneCountryCode);
  }

  async sendResetPasswordSms(phone: string, phoneCountryCode?: string, accessToken?: string): Promise<void> {
    await this.sendPhoneCode(phone, this.codeContext('reset-password', accessToken), phoneCountryCode);
  }

  async sendBindPhoneSms(accessToken: string, phone: string, phoneCountryCode?: string): Promise<void> {
    await this.sendPhoneCode(phone, this.codeContext('phone-new', accessToken), phoneCountryCode);
  }

  async sendDeleteAccountSms(accessToken: string, phone: string, phoneCountryCode?: string): Promise<void> {
    await this.sendPhoneCode(phone, this.codeContext('delete-account', accessToken), phoneCountryCode);
  }

  async sendOwnerTransferSms(userId: string, phone: string): Promise<void> {
    await this.sendPhoneCode(phone, { purpose: 'owner-transfer', actor: `local:${userId}` });
  }

  async loginByPhoneCode(phone: string, code: string, phoneCountryCode?: string): Promise<LogtoLoginResult> {
    return this.signInByPhoneCode(phone, code, { purpose: 'login', actor: '' }, true, phoneCountryCode);
  }

  async verifyExistingPhoneCode(phone: string, code: string, userId: string): Promise<LogtoLoginResult> {
    return this.signInByPhoneCode(phone, code, { purpose: 'owner-transfer', actor: `local:${userId}` }, false);
  }

  async loginByAccountPassword(account: string, password: string): Promise<LogtoLoginResult> {
    const invalid = this.t('账号或密码错误', 'Incorrect email or password.');
    const user = await this.findUserByAccount(account);
    if (!user) {
      throw new LogtoAccountNotFoundError();
    }
    const hasPassword = await this.userHasPassword(user.id);
    if (!hasPassword) {
      throw new HttpException(
        {
          code: ErrorCode.PASSWORD_MIGRATION_REQUIRED,
          message: this.t(
            '登录服务已升级，请用短信验证码重新设置密码后再登录',
            'Sign-in has been upgraded. Please reset your password with an email verification code, then sign in.',
          ),
        },
        HttpStatus.CONFLICT,
      );
    }
    const verify = await this.managementApi('POST', `/users/${user.id}/password/verify`, { password });
    if (verify.status === 400 || verify.status === 401 || verify.status === 422) {
      throw new BadRequestException(invalid);
    }
    if (!verify.ok) {
      this.logger.warn(`Logto 密码校验失败 (${verify.status}): ${JSON.stringify(verify.json)}`);
      throw new BadRequestException(invalid);
    }
    return this.toLoginResult(user);
  }

  async sendRegisterEmail(email: string): Promise<void> {
    await this.sendEmailCodeTo(email, { purpose: 'register', actor: '' });
  }

  async registerByEmailCode(
    email: string,
    code: string,
    password: string,
    nickname?: string,
  ): Promise<LogtoLoginResult> {
    const normalized = email.trim().toLowerCase();
    await this.verifyCode('email', normalized, code, { purpose: 'register', actor: '' });
    let user = await this.findUserByEmail(normalized);
    if (!user) {
      user = await this.createUser({
        primaryEmail: normalized,
        password,
        name: nickname,
      });
    } else if (!(await this.userHasPassword(user.id))) {
      await this.managementApi('PATCH', `/users/${user.id}/password`, { password });
    }
    return this.toLoginResult(user, {
      email: normalized,
      emailVerified: true,
    });
  }

  /** 海外注册：邮箱验证码 + 密码。邮箱已在 Logto 注册则拒绝（不借注册接口登录已有账号）。 */
  async registerOverseasByEmailCode(
    email: string,
    code: string,
    password: string,
    nickname?: string,
  ): Promise<LogtoLoginResult> {
    const normalized = email.trim().toLowerCase();
    await this.verifyCode('email', normalized, code, { purpose: 'register', actor: '' });
    if (await this.findUserByEmail(normalized)) {
      throw new ConflictException(
        'This email is already registered. Please sign in or reset your password instead.',
      );
    }
    const user = await this.createUser({ primaryEmail: normalized, password, name: nickname });
    return this.toLoginResult(user, { email: normalized, emailVerified: true });
  }

  /**
   * 海外社交登录回调：授权码换 token，再取 userinfo（需授权时带 identities scope）。
   * redirectUri 由调用方按白名单校验后传入，必须与授权请求里的完全一致。
   */
  async exchangeOverseasCode(code: string, redirectUri: string): Promise<LogtoOverseasIdentity> {
    const appId = await this.appId();
    const appSecret = this.appSecret();
    if (!appId || !appSecret) {
      throw new BadRequestException('Sign-in is not configured. Please contact support.');
    }
    const tokenRes = await fetch(`${await this.endpoint()}/oidc/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
    });
    const tokenJson = await this.readJson(tokenRes);
    const accessToken = trimmed(tokenJson?.access_token);
    if (!tokenRes.ok || !accessToken) {
      this.logger.warn(`Logto 授权码交换失败: ${JSON.stringify(tokenJson)}`);
      throw new BadRequestException('Sign-in failed. Please try again.');
    }
    const infoRes = await fetch(`${await this.endpoint()}/oidc/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const info = await this.readJson(infoRes);
    const sub = trimmed(info?.sub);
    if (!infoRes.ok || !sub) {
      this.logger.warn(`Logto userinfo 失败 (${infoRes.status}): ${JSON.stringify(info)}`);
      throw new BadRequestException('Sign-in failed. Please try again.');
    }
    const targets = info?.identities && typeof info.identities === 'object'
      ? Object.keys(info.identities as Record<string, unknown>)
      : [];
    const social = targets.map((target) => SOCIAL_TARGET_TO_CONNECTION[target]).find(Boolean);
    return {
      sub,
      email: trimmed(info?.email)?.toLowerCase(),
      emailVerified: info?.email_verified === true,
      connection: social ?? LOGTO_PASSWORD_CONNECTION,
    };
  }

  async resetPasswordBySms(
    phone: string, code: string, newPassword: string, phoneCountryCode?: string, accessToken?: string,
  ): Promise<void> {
    await this.resetPasswordByCode('phone', this.toLogtoPhone(phone, phoneCountryCode), code, newPassword, accessToken);
  }

  async sendResetPasswordEmail(email: string, accessToken?: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('reset-password', accessToken));
  }

  async resetPasswordByEmail(email: string, code: string, newPassword: string, accessToken?: string): Promise<void> {
    await this.resetPasswordByCode('email', email.trim().toLowerCase(), code, newPassword, accessToken);
  }

  private async resetPasswordByCode(
    kind: 'phone' | 'email', contact: string, code: string, password: string, accessToken?: string,
  ): Promise<void> {
    const actor = accessToken ? this.logtoUserIdFromToken(accessToken) : undefined;
    if (actor) await this.assertUserContact(actor, kind === 'phone' ? 'primaryPhone' : 'primaryEmail', contact);
    await this.verifyCode(kind, contact, code, this.codeContext('reset-password', accessToken));
    let user = actor ? { id: actor } : kind === 'phone'
      ? await this.findUserByPhone(contact) : await this.findUserByEmail(contact);
    if (!user) user = await this.createUser(kind === 'phone' ? { primaryPhone: contact } : { primaryEmail: contact });
    const res = await this.managementApi('PATCH', `/users/${user.id}/password`, { password });
    if (!res.ok) throw new BadRequestException('密码重置失败');
  }

  async updatePassword(accessToken: string, oldPassword: string, newPassword: string): Promise<void> {
    const userId = this.logtoUserIdFromToken(accessToken);
    const verify = await this.managementApi('POST', `/users/${userId}/password/verify`, {
      password: oldPassword,
    });
    if (!verify.ok) throw new BadRequestException('当前密码不正确');
    const res = await this.managementApi('PATCH', `/users/${userId}/password`, { password: newPassword });
    if (!res.ok) throw new BadRequestException('密码修改失败');
  }

  async deleteAccountByPhoneCode(
    accessToken: string,
    phone: string,
    code: string,
    phoneCountryCode?: string,
  ): Promise<void> {
    const logtoPhone = this.toLogtoPhone(phone, phoneCountryCode);
    const userId = this.logtoUserIdFromToken(accessToken);
    await this.verifyCode('phone', logtoPhone, code, this.codeContext('delete-account', accessToken));
    await this.assertUserContact(userId, 'primaryPhone', logtoPhone);
    const res = await this.managementApi('DELETE', `/users/${userId}`);
    if (!res.ok && res.status !== 404) {
      this.logger.warn(`Logto 注销失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException('注销失败');
    }
  }

  async updatePhoneByCurrentVerify(
    accessToken: string,
    currentPhone: string,
    currentCode: string,
    newPhone: string,
    newCode: string,
    opts: { currentCountryCode?: string; newCountryCode?: string } = {},
  ): Promise<void> {
    const oldLogtoPhone = this.toLogtoPhone(currentPhone, opts.currentCountryCode);
    const newLogtoPhone = this.toLogtoPhone(newPhone, opts.newCountryCode);
    await this.verifyCode('phone', oldLogtoPhone, currentCode, this.codeContext('phone-current', accessToken));
    await this.verifyCode('phone', newLogtoPhone, newCode, this.codeContext('phone-new', accessToken));
    const userId = this.logtoUserIdFromToken(accessToken);
    await this.assertUserContact(userId, 'primaryPhone', oldLogtoPhone);
    const res = await this.managementApi('PATCH', `/users/${userId}`, { primaryPhone: newLogtoPhone });
    if (!res.ok) {
      this.logger.warn(`Logto 换手机失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException('手机号修改失败');
    }
  }

  async sendBindEmailCode(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('email-bind', accessToken));
  }

  async sendUnbindEmailCode(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('email-unbind', accessToken));
  }

  async sendCurrentEmailChangeCode(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('email-change-current', accessToken));
  }

  async sendChangeEmailCode(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('email-change-new', accessToken));
  }

  async sendDeleteAccountEmail(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('delete-account', accessToken));
  }

  async sendPhoneBindingEmail(accessToken: string, email: string): Promise<void> {
    await this.sendEmailCodeTo(email, this.codeContext('phone-bind-current', accessToken));
  }

  async bindPhoneByEmailVerify(
    accessToken: string, email: string, emailCode: string, phone: string, phoneCode: string,
  ): Promise<void> {
    const id = this.logtoUserIdFromToken(accessToken);
    const current = await this.managementApi('GET', `/users/${id}`);
    if (!current.ok || current.json?.primaryPhone || current.json?.primaryEmail !== email.trim().toLowerCase()) {
      throw new BadRequestException('账号联系方式已变化，请重新登录后再操作');
    }
    const newPhone = this.toLogtoPhone(phone);
    await this.verifyCode('email', email.trim().toLowerCase(), emailCode, this.codeContext('phone-bind-current', accessToken));
    await this.verifyCode('phone', newPhone, phoneCode, this.codeContext('phone-new', accessToken));
    const result = await this.managementApi('PATCH', `/users/${id}`, { primaryPhone: newPhone });
    if (!result.ok) throw new BadRequestException('手机号绑定失败');
  }

  async deleteAccountByEmailCode(accessToken: string, email: string, code: string): Promise<void> {
    const id = this.logtoUserIdFromToken(accessToken);
    const normalized = email.trim().toLowerCase();
    await this.assertUserContact(id, 'primaryEmail', normalized);
    await this.verifyCode('email', normalized, code, this.codeContext('delete-account', accessToken));
    const result = await this.managementApi('DELETE', `/users/${id}`);
    if (!result.ok && result.status !== 404) throw new BadRequestException('注销失败');
  }

  async bindEmail(accessToken: string, email: string, code: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    await this.verifyCode('email', normalized, code, this.codeContext('email-bind', accessToken));
    const userId = this.logtoUserIdFromToken(accessToken);
    const res = await this.managementApi('PATCH', `/users/${userId}`, { primaryEmail: normalized });
    if (!res.ok) {
      this.logger.warn(`Logto 绑定邮箱失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException('邮箱绑定失败');
    }
  }

  async unbindEmail(accessToken: string, code: string): Promise<void> {
    const userId = this.logtoUserIdFromToken(accessToken);
    const userRes = await this.managementApi('GET', `/users/${userId}`);
    const email = typeof userRes.json?.primaryEmail === 'string' ? userRes.json.primaryEmail : '';
    if (!userRes.ok) throw new BadRequestException('账号信息获取失败');
    if (!email) throw new BadRequestException('当前账号未绑定邮箱');
    // 门户支持手机号登录；无短信服务时还必须有密码，确保解绑后仍可登录。
    if (!normalizeMainlandPhone(userRes.json?.primaryPhone)
      || (this.pickEnv('SMS_ENABLED') !== 'true' && !await this.userHasPassword(userId))) {
      throw new BadRequestException('请先绑定可用于登录的手机号，再解绑邮箱');
    }
    await this.verifyCode('email', email, code, this.codeContext('email-unbind', accessToken));
    const res = await this.managementApi('PATCH', `/users/${userId}`, { primaryEmail: null });
    if (!res.ok) {
      this.logger.warn(`Logto 解绑邮箱失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException('邮箱解绑失败');
    }
  }

  async changeEmail(
    accessToken: string,
    oldEmail: string,
    oldCode: string,
    newEmail: string,
    newCode: string,
  ): Promise<void> {
    await this.verifyCode('email', oldEmail.trim().toLowerCase(), oldCode, this.codeContext('email-change-current', accessToken));
    await this.verifyCode('email', newEmail.trim().toLowerCase(), newCode, this.codeContext('email-change-new', accessToken));
    const userId = this.logtoUserIdFromToken(accessToken);
    await this.assertUserContact(userId, 'primaryEmail', oldEmail.trim().toLowerCase());
    const res = await this.managementApi('PATCH', `/users/${userId}`, {
      primaryEmail: newEmail.trim().toLowerCase(),
    });
    if (!res.ok) {
      this.logger.warn(`Logto 换绑邮箱失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException('邮箱修改失败');
    }
  }

  private async signInByPhoneCode(
    phone: string,
    code: string,
    context: CodeContext,
    autoRegister: boolean,
    phoneCountryCode?: string,
  ): Promise<LogtoLoginResult> {
    const logtoPhone = this.toLogtoPhone(phone, phoneCountryCode);
    await this.verifyCode('phone', logtoPhone, code, context);
    let user = await this.findUserByPhone(logtoPhone);
    if (!user) {
      if (!autoRegister) throw new BadRequestException('短信验证码登录失败');
      user = await this.createUser({ primaryPhone: logtoPhone, name: normalizeMainlandPhone(phone) });
    }
    return this.toLoginResult(user, {
      phone: normalizeMainlandPhone(phone) ?? undefined,
      phoneVerified: true,
    });
  }

  private codeContext(purpose: CodePurpose, accessToken?: string): CodeContext {
    return { purpose, actor: accessToken ? this.logtoUserIdFromToken(accessToken) : '' };
  }

  private async sendPhoneCode(phone: string, context: CodeContext, country?: string): Promise<void> {
    await this.sendCode('phone', this.toLogtoPhone(phone, country), context);
  }

  private async sendEmailCodeTo(email: string, context: CodeContext): Promise<void> {
    await this.sendCode('email', email.trim().toLowerCase(), context);
  }

  /** Logto Generic 验证码按收件人共用一个槽位；本地保存用途及操作人，不保存验证码。 */
  private async sendCode(kind: 'phone' | 'email', recipient: string, context: CodeContext): Promise<void> {
    await this.withCodeLock(kind, recipient, async (key, redis) => {
      // 新发码使旧用途失效；发码失败也不能把旧验证码重新解释成新用途。
      await redis.del(key);
      const result = await this.managementApi('POST', '/verification-codes', { [kind]: recipient });
      if (!result.ok) throw new BadRequestException('验证码发送失败，请稍后重试');
      await redis.set(key, JSON.stringify(context), 'EX', 300);
    });
  }

  private async verifyCode(kind: 'phone' | 'email', recipient: string, code: string, context: CodeContext): Promise<void> {
    await this.withCodeLock(kind, recipient, async (key, redis) => {
      if (await redis.get(key) !== JSON.stringify(context)) {
        throw new BadRequestException('验证码用途不匹配或已过期，请重新获取');
      }
      const result = await this.managementApi('POST', '/verification-codes/verify', {
        [kind]: recipient, verificationCode: code,
      });
      if (!result.ok) throw new BadRequestException('验证码错误或已过期');
      await redis.del(key);
    });
  }

  private async withCodeLock(
    kind: 'phone' | 'email', recipient: string,
    action: (key: string, redis: RedisService) => Promise<void>,
  ): Promise<void> {
    if (!this.redis) throw new BadRequestException('验证码会话存储未配置');
    const hash = createHash('sha256').update(`${this.m2mAppId()}:${kind}:${recipient}`).digest('hex');
    const key = `logto:otp:${hash}`;
    const lock = `${key}:lock`;
    const token = randomUUID();
    if (await this.redis.set(lock, token, 'EX', 60, 'NX') !== 'OK') {
      throw new BadRequestException('验证码正在处理，请稍后重试');
    }
    try {
      await action(key, this.redis);
    } finally {
      await this.redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
        1, lock, token,
      );
    }
  }

  private async findUserByAccount(account: string): Promise<LogtoUser | null> {
    const value = account.trim();
    if (value.includes('@')) return this.findUserByEmail(value.toLowerCase());
    const phone = normalizeMainlandPhone(value);
    if (!phone) return this.findUserByUsername(value);
    return this.findUserByPhone(this.toLogtoPhone(phone));
  }

  private findUserByPhone(phone: string): Promise<LogtoUser | null> {
    return this.findUserByIdentifier('primaryPhone', phone);
  }

  private findUserByEmail(email: string): Promise<LogtoUser | null> {
    return this.findUserByIdentifier('primaryEmail', email);
  }

  private findUserByUsername(username: string): Promise<LogtoUser | null> {
    return this.findUserByIdentifier('username', username);
  }

  private async findUserByIdentifier(field: 'primaryPhone' | 'primaryEmail' | 'username', identifier: string): Promise<LogtoUser | null> {
    for (let page = 1; ; page += 1) {
      const res = await this.managementApi('GET', `/users?search=${encodeURIComponent(identifier)}&page=${page}&page_size=100`);
      if (!res.ok || !Array.isArray(res.json)) throw new BadRequestException('Logto 用户查询失败');
      const found = (res.json as LogtoUser[]).find((user) => field === 'primaryEmail'
        ? user.primaryEmail?.toLowerCase() === identifier : user[field] === identifier);
      if (found) return found;
      if (res.json.length < 100) return null;
    }
  }

  private async userHasPassword(userId: string): Promise<boolean> {
    const res = await this.managementApi('GET', `/users/${userId}/has-password`);
    if (!res.ok) throw new BadRequestException('Logto 密码状态查询失败');
    return res.json?.hasPassword === true;
  }

  private async createUser(input: {
    primaryPhone?: string;
    primaryEmail?: string;
    password?: string;
    name?: string;
  }): Promise<LogtoUser> {
    const res = await this.managementApi('POST', '/users', {
      primaryPhone: input.primaryPhone,
      primaryEmail: input.primaryEmail,
      password: input.password,
      name: input.name,
    });
    if (!res.ok || !res.json?.id) {
      this.logger.warn(`Logto 创建用户失败: ${JSON.stringify(res.json)}`);
      throw new BadRequestException(
        res.status === 422 && input.password
          ? this.passwordRejectedMessage(res)
          : this.t('注册失败', 'Sign up failed. Please try again.'),
      );
    }
    return res.json as LogtoUser;
  }

  /** Logto 按密码策略拒绝时返回 422 password.rejected；其余情况给通用文案。 */
  private passwordRejectedMessage(res: { status: number; json: any }): string {
    const code = typeof res.json?.code === 'string' ? res.json.code : '';
    if (res.status === 422 && code.startsWith('password')) {
      return this.t(
        '密码不符合要求：至少 8 位，避免常见密码、连续或重复字符、包含邮箱或姓名',
        'Password does not meet the requirements: use at least 8 characters and avoid common passwords, repeated or sequential characters, and your email or name.',
      );
    }
    return this.t('密码设置失败，请稍后重试', 'Failed to set the password. Please try again.');
  }

  private toLoginResult(
    user: LogtoUser,
    overrides: Partial<LogtoIdentity> = {},
  ): LogtoLoginResult {
    const phone = normalizeMainlandPhone(user.primaryPhone) ?? undefined;
    return {
      identity: {
        sub: user.id,
        email: user.primaryEmail ?? undefined,
        emailVerified: Boolean(user.primaryEmail),
        phone,
        phoneVerified: Boolean(phone),
        ...overrides,
      },
      accessToken: `logto:${user.id}`,
      expiresIn: 14 * 24 * 3600,
    };
  }

  private logtoUserIdFromToken(accessToken: string): string {
    if (accessToken.startsWith('logto:') && accessToken.length > 6) {
      return accessToken.slice('logto:'.length);
    }
    throw new BadRequestException('登录态已过期，请重新登录后再操作');
  }

  private async assertUserContact(userId: string, field: 'primaryPhone' | 'primaryEmail', expected: string): Promise<void> {
    const res = await this.managementApi('GET', `/users/${userId}`);
    if (!res.ok || res.json?.[field] !== expected) {
      throw new BadRequestException('账号联系方式已变化，请重新登录后再操作');
    }
  }

  private toLogtoPhone(phone: string, phoneCountryCode?: string): string {
    const normalized = normalizeMainlandPhone(phone);
    if (!normalized) throw new BadRequestException('手机号格式不正确');
    normalizeMainlandCountryCode(phoneCountryCode);
    return `86${normalized}`;
  }

  private async managementApi(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ ok: boolean; status: number; json: any }> {
    const token = await this.getM2mToken();
    const res = await fetch(`${this.pickEnv('INTERNAL_ENDPOINT') ?? await this.endpoint()}/api${path}`, {
      signal: AbortSignal.timeout(15_000),
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { ok: res.ok, status: res.status, json: await this.readJson(res) };
  }

  private async getM2mToken(): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 30_000) {
      return this.cachedToken.value;
    }
    const appId = this.m2mAppId();
    const appSecret = this.m2mAppSecret();
    if (!appId || !appSecret) throw new BadRequestException('Logto 未配置');
    const tokenEndpoint = this.pickEnv('MANAGEMENT_TOKEN_ENDPOINT')
      ?? `${this.pickEnv('INTERNAL_ENDPOINT') ?? await this.endpoint()}/oidc/token`;
    const res = await fetch(tokenEndpoint, {
      signal: AbortSignal.timeout(15_000),
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        resource: this.managementResource(),
        scope: 'all',
      }),
    });
    const json = await this.readJson(res);
    const accessToken = trimmed(json?.access_token);
    if (!res.ok || !accessToken) {
      this.logger.warn(`Logto M2M token 失败: ${JSON.stringify(json)}`);
      throw new BadRequestException('Logto 未配置');
    }
    const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 3600;
    this.cachedToken = { value: accessToken, expiresAt: Date.now() + expiresIn * 1000 };
    return accessToken;
  }

  private async readJson(res: Response): Promise<any> {
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private async endpoint(): Promise<string> {
    const oauth = await this.runtimeConfig?.getOAuthConfig();
    const endpoint = trimmed(oauth?.logtoAppHost) ?? this.pickEnv('ENDPOINT');
    if (!endpoint) throw new BadRequestException('Logto Endpoint 未配置');
    return endpoint.replace(/\/$/, '');
  }

  private managementResource(): string {
    return this.pickEnv('MANAGEMENT_RESOURCE') ?? 'https://default.logto.app/api';
  }

  private m2mAppId(): string | undefined {
    return this.pickEnv('M2M_APP_ID');
  }

  private m2mAppSecret(): string | undefined {
    return this.pickEnv('M2M_APP_SECRET');
  }

  private async appId(): Promise<string | undefined> {
    const oauth = await this.runtimeConfig?.getOAuthConfig();
    return trimmed(oauth?.logtoAppId) ?? this.pickEnv('APP_ID');
  }

  private appSecret(): string | undefined {
    return this.pickEnv('APP_SECRET');
  }

  private redirectUri(): string | undefined {
    return this.pickEnv('REDIRECT_URI');
  }

  /**
   * 当前进程只服务一个 region。优先读 LOGTO_DOMESTIC_* / LOGTO_OVERSEAS_*，
   * 没有再回退无前缀的 LOGTO_*（该集群自己的 Logto）。
   */
  private pickEnv(suffix: string): string | undefined {
    const region = this.currentRegion();
    const regional = region === 'overseas'
      ? trimmed(this.config.get<string>(`LOGTO_OVERSEAS_${suffix}`))
      : trimmed(this.config.get<string>(`LOGTO_DOMESTIC_${suffix}`));
    return regional ?? trimmed(this.config.get<string>(`LOGTO_${suffix}`));
  }

  private currentRegion(): 'domestic' | 'overseas' {
    const fromEnv = String(this.config.get<string>('PLATFORM_REGION') ?? '').trim().toLowerCase();
    if (fromEnv === 'overseas' || fromEnv === 'global' || fromEnv === 'intl' || fromEnv === 'international') {
      return 'overseas';
    }
    if (fromEnv === 'domestic' || fromEnv === 'cn' || fromEnv === 'china') return 'domestic';
    return 'domestic';
  }
}
