import type { User } from '@ruidong/shared';
import { getStoredAttributionForRequest } from '@/lib/attribution';
import { resolveApiBase } from '@/lib/api-base';

const BASE = resolveApiBase();

export class AuthApiError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'AuthApiError';
    this.code = code;
  }
}

export interface CheckAuthOptions {
  refreshOnUnauthorized?: boolean;
}

export interface Auth0RegisterResult {
  email: string;
}

export async function login(emailOrPhone: string, password: string): Promise<User> {
  // 检测输入是邮箱还是手机号（中国手机号 1 开头 11 位）
  const isPhone = /^1\d{10}$/.test(emailOrPhone);
  const credential = isPhone
    ? { phone: emailOrPhone }
    : { email: emailOrPhone };

  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...credential, password }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '登录失败');
  }
  return data.data.user;
}

export async function auth0Login(email: string, password: string): Promise<User> {
  const res = await fetch(`${BASE}/auth/auth0-login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '登录失败');
  }
  return data.data.user;
}

export async function register(email: string, password: string, nickname?: string): Promise<User> {
  const res = await fetch(`${BASE}/auth/register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, nickname, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '注册失败');
  }
  return data.data.user;
}

export async function auth0Register(
  email: string,
  password: string,
  nickname?: string,
): Promise<Auth0RegisterResult> {
  const res = await fetch(`${BASE}/auth/auth0-register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, nickname, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '注册失败');
  }
  return data.data;
}

/** 海外 Logto：发邮箱验证码。scene=reset 时后端对未注册邮箱也返回成功（不暴露账号是否存在）。 */
export async function sendLogtoEmailCode(email: string, scene: 'register' | 'reset'): Promise<void> {
  const res = await fetch(`${BASE}/auth/logto/email/send-code`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, scene }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || 'Failed to send the verification code');
  }
}

/** 海外 Logto：邮箱验证码 + 密码注册，成功后已登录。 */
export async function logtoRegister(
  email: string,
  code: string,
  password: string,
  nickname?: string,
): Promise<User> {
  const res = await fetch(`${BASE}/auth/logto/register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, password, nickname, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || 'Sign up failed');
  }
  return data.data.user;
}

/** 海外 Logto：邮箱验证码重置密码（未登录）。 */
export async function logtoResetPassword(email: string, code: string, newPassword: string): Promise<void> {
  const res = await fetch(`${BASE}/auth/logto/forgot-password/reset`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, newPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || 'Password reset failed');
  }
}

/**
 * 发送 Logto 登录短信验证码。
 * captchaVerifyParam 为阿里云验证码 2.0 控件产出的校验参数（人机验证），后端校验通过才真正发短信。
 * 返回后端结果：captchaVerifyResult=人机验证是否通过、bizResult=是否已发短信，供阿里云控件 captchaVerifyCallback 使用。
 */
export async function sendLogtoSms(
  phone: string,
  captchaVerifyParam?: string,
): Promise<{ captchaVerifyResult: boolean; bizResult: boolean }> {
  const res = await fetch(`${BASE}/auth/logto/sms/send`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(phone.includes("@") ? { email: phone } : { phone }), ...(captchaVerifyParam ? { captchaVerifyParam } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '验证码发送失败');
  }
  return {
    captchaVerifyResult: data.data?.captchaVerifyResult ?? true,
    bizResult: data.data?.bizResult ?? true,
  };
}

/** 账号(手机号 / 邮箱)+ 密码登录（Logto），成功后返回用户。 */
export async function logtoAccountLogin(account: string, password: string): Promise<User> {
  const res = await fetch(`${BASE}/auth/logto/email-login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ account, password, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new AuthApiError(
      data.message || '登录失败',
      typeof data.code === 'string' ? data.code : undefined,
    );
  }
  return data.data.user;
}

/** 发送 Logto 注册邮箱验证码（CHANNEL_REGISTER）。 */
export async function sendLogtoRegisterEmail(email: string): Promise<void> {
  const res = await fetch(`${BASE}/auth/logto/email/register-send`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '验证码发送失败');
  }
}

/** 邮箱验证码 + 密码注册（Logto），写入用户池并自动登录，返回用户。 */
export async function logtoEmailRegister(
  email: string,
  code: string,
  password: string,
  nickname?: string,
): Promise<User> {
  const res = await fetch(`${BASE}/auth/logto/email-register`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code, password, nickname, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '注册失败');
  }
  return data.data.user;
}

// logtoSendResetEmail（邮箱版重置密码）已移除：忘记密码统一走下方短信验证码链路
// （sendForgotPasswordSms + resetForgotPassword），后端对应端点亦已删除。

/** 忘记密码-前置校验手机号是否已注册（人机验证前调用）。未注册则抛异常。 */
export async function checkForgotPhoneRegistered(phone: string): Promise<void> {
  const res = await fetch(`${BASE}/auth/logto/forgot-password/${phone.includes("@") ? "email/check" : "check-phone"}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(phone.includes("@") ? { email: phone } : { phone }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '校验失败');
  }
}

/**
 * 忘记密码-发送短信验证码（公开/未登录，CHANNEL_RESET_PASSWORD）。
 * captchaVerifyParam 为阿里云验证码控件产物;返回与 sendLogtoSms 同形,供 captchaVerifyCallback 使用。
 */
export async function sendForgotPasswordSms(
  phone: string,
  captchaVerifyParam?: string,
): Promise<{ captchaVerifyResult: boolean; bizResult: boolean }> {
  const res = await fetch(`${BASE}/auth/logto/forgot-password/${phone.includes("@") ? "email/send" : "send"}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(phone.includes("@") ? { email: phone } : { phone }), ...(captchaVerifyParam ? { captchaVerifyParam } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '验证码发送失败');
  }
  return {
    captchaVerifyResult: data.data?.captchaVerifyResult ?? true,
    bizResult: data.data?.bizResult ?? true,
  };
}

/** 忘记密码-手机验证码重置登录密码（公开/未登录）。 */
export async function resetForgotPassword(
  phone: string,
  code: string,
  newPassword: string,
): Promise<void> {
  const res = await fetch(`${BASE}/auth/logto/forgot-password/${phone.includes("@") ? "email/reset" : "reset"}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(phone.includes("@") ? { email: phone } : { phone }), code, newPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '密码重置失败');
  }
}

/** 手机号验证码登录（Logto），成功后返回用户。 */
export async function loginByLogtoSms(phone: string, code: string): Promise<User> {
  const res = await fetch(`${BASE}/auth/logto/sms/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code, ...getStoredAttributionForRequest() }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '登录失败');
  }
  return data.data.user;
}

export async function logout(): Promise<void> {
  await fetch(`${BASE}/auth/logout`, {
    method: 'POST',
    credentials: 'include',
  });
}

// ============================
// 账号安全（国内版手机验证码式：改密 / 换手机 / 注销）
// ============================

export type SecuritySmsScene =
  | 'reset-password'
  | 'change-phone-current'
  | 'change-phone-new'
  | 'delete-account'
  | 'transfer-enterprise-owner';

/** 发送账号安全短信验证码（改密 / 换手机当前号 / 换手机新号）。 */
export async function sendSecuritySms(scene: SecuritySmsScene, newPhone?: string): Promise<void> {
  const res = await fetch(`${BASE}/user/security/send-sms`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scene, ...(newPhone ? { newPhone } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '验证码发送失败');
  }
}

/** 手机验证码重置登录密码（无需旧密码）。 */
export async function resetLoginPasswordBySms(code: string, newPassword: string, channel: 'phone' | 'email' = 'phone'): Promise<void> {
  const res = await fetch(`${BASE}/user/security/password`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, newPassword, channel }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '密码修改失败');
  }
}

/** 换绑手机号（当前号验证码 + 新号 + 新号验证码），返回更新后的用户。 */
export async function changePhone(
  currentCode: string,
  newPhone: string,
  newCode: string,
): Promise<User> {
  const res = await fetch(`${BASE}/user/security/phone`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentCode, newPhone, newCode }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '手机号修改失败');
  }
  return data.data;
}

/** 注销账号（需当前手机验证码 step-up；注销 Logto + 本地软删；成功后应登出）。 */
export async function deleteAccount(code: string, channel: 'phone' | 'email' = 'phone'): Promise<void> {
  const res = await fetch(`${BASE}/user/security/delete-account`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, channel }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '注销失败');
  }
}

// ============================
// 账号安全：邮箱验证码绑定 / 换绑（国内版）
// ============================

export type EmailCodeScene =
  | 'bind-email'
  | 'unbind-email'
  | 'change-email-current'
  | 'change-email-new'
  | 'reset-password'
  | 'delete-account'
  | 'bind-phone-current';

/** 发送邮箱验证码（绑定新邮箱 / 换绑旧邮箱 / 换绑新邮箱）。 */
export async function sendSecurityEmailCode(scene: EmailCodeScene, newEmail?: string): Promise<void> {
  const res = await fetch(`${BASE}/user/security/send-email-code`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scene, ...(newEmail ? { newEmail } : {}) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '验证码发送失败');
  }
}

/** 首次绑定邮箱（新邮箱 + 验证码），返回更新后的用户。 */
export async function bindEmail(email: string, code: string): Promise<User> {
  const res = await fetch(`${BASE}/user/security/email`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '邮箱绑定失败');
  }
  return data.data;
}

/** 换绑邮箱（旧邮箱验证码 + 新邮箱 + 新邮箱验证码），返回更新后的用户。 */
export async function changeEmail(
  currentCode: string,
  newEmail: string,
  newCode: string,
): Promise<User> {
  const res = await fetch(`${BASE}/user/security/email`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentCode, newEmail, newCode }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '邮箱修改失败');
  }
  return data.data;
}

/** 解绑邮箱（当前邮箱验证码授权），返回更新后的用户。 */
export async function unbindEmail(code: string): Promise<User> {
  const res = await fetch(`${BASE}/user/security/email`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const data = await res.json();
  if (!res.ok || data.code !== 0) {
    throw new Error(data.message || '邮箱解绑失败');
  }
  return data.data;
}

export async function checkAuth(options: CheckAuthOptions = {}): Promise<User | null> {
  try {
    const res = await fetch(`${BASE}/user/profile`, {
      credentials: 'include',
    });
    if (!res.ok) {
      if (res.status === 401 && options.refreshOnUnauthorized !== false) {
        // try refresh
        const refreshRes = await fetch(`${BASE}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
        });
        if (refreshRes.ok) {
          const retryRes = await fetch(`${BASE}/user/profile`, {
            credentials: 'include',
          });
          if (retryRes.ok) {
            const data = await retryRes.json();
            return data.data;
          }
        }
      }
      return null;
    }
    const data = await res.json();
    return data.data;
  } catch {
    return null;
  }
}
