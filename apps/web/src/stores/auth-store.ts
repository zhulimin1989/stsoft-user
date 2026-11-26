import { create } from 'zustand';
import type { UpdateProfileInput, User } from '@ruidong/shared';
import * as authLib from '@/lib/auth';
import type { CheckAuthOptions } from '@/lib/auth';
import { api } from '@/lib/api-client';

// 建立新会话时清掉上一会话残留的 tenant 选择：api client 会把 localStorage 里的
// currentTenantId 作为 X-Tenant-Id 带在每个请求上，若新用户不属于该 team，后端
// JwtStrategy 会 403「无权访问该团队」。这会让登录/注册后首个受保护请求（如实名状态
// 查询）静默失败 —— ProtectedRoute 的 catch 把异常当作"已实名"放行，导致实名页不弹出。
// OIDC 回调（auth0/logto）已各自清理；此处覆盖本地账号/短信/手机注册等直连流程。
function startSession(set: (partial: { user: User | null }) => void, user: User): void {
  api.setTenantId(null);
  set({ user });
}

export interface AuthState {
  user: User | null;
  loading: boolean;
  login: (emailOrPhone: string, password: string) => Promise<void>;
  loginWithLocalPassword: (emailOrPhone: string, password: string) => Promise<void>;
  loginByPhoneCode: (phone: string, code: string) => Promise<void>;
  loginByLogtoAccount: (account: string, password: string) => Promise<void>;
  registerByLogtoEmail: (
    email: string,
    code: string,
    password: string,
    nickname?: string,
  ) => Promise<void>;
  register: (email: string, password: string, nickname?: string) => Promise<void>;
  updateProfile: (data: UpdateProfileInput) => Promise<void>;
  logout: () => Promise<void>;
  refresh: (options?: CheckAuthOptions) => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,

  login: async (emailOrPhone: string, password: string) => {
    // 国际版邮箱密码登录走 Auth0 内嵌（test-aws-cn 行为）；会话管理沿用 startSession
    const user = await authLib.auth0Login(emailOrPhone, password);
    startSession(set, user);
  },

  loginWithLocalPassword: async (emailOrPhone: string, password: string) => {
    const user = await authLib.login(emailOrPhone, password);
    startSession(set, user);
  },

  loginByPhoneCode: async (phone: string, code: string) => {
    const user = await authLib.loginByLogtoSms(phone, code);
    startSession(set, user);
  },

  loginByLogtoAccount: async (account: string, password: string) => {
    const user = await authLib.logtoAccountLogin(account, password);
    startSession(set, user);
  },

  registerByLogtoEmail: async (
    email: string,
    code: string,
    password: string,
    nickname?: string,
  ) => {
    const user = await authLib.logtoEmailRegister(email, code, password, nickname);
    startSession(set, user);
  },

  register: async (email: string, password: string, nickname?: string) => {
    const user = await authLib.register(email, password, nickname);
    startSession(set, user);
  },

  updateProfile: async (data: UpdateProfileInput) => {
    const user = await api.patch<User>('/user/profile', data);
    set({ user });
  },

  logout: async () => {
    await authLib.logout();
    api.setTenantId(null);
    set({ user: null });
  },

  refresh: async (options?: CheckAuthOptions) => {
    set({ loading: true });
    try {
      const user = await authLib.checkAuth(options);
      set({ user, loading: false });
    } catch {
      set({ user: null, loading: false });
    }
  },
}));
