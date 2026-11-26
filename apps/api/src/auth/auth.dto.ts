import { z } from 'zod';
import { forgotPasswordResetSchema } from '@ruidong/shared';

export { RegisterInput, LoginInput } from '@ruidong/shared';
export { registerSchema, loginSchema } from '@ruidong/shared';

export const auth0RegisterSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(8, '密码至少8位').max(64, '密码最多64位'),
  nickname: z.string().max(30, '昵称最多30字').optional(),
});

export type Auth0RegisterInput = z.infer<typeof auth0RegisterSchema>;

export const auth0LoginSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  password: z.string().min(1, '请输入密码'),
});

export type Auth0LoginInput = z.infer<typeof auth0LoginSchema>;

// 海外 Logto（AUTH_IDP=logto + region=overseas）：邮箱验证码注册 / 找回密码。海外前端整站英文。
const overseasLogtoEmail = z.string().trim().toLowerCase().email('Please enter a valid email address.');
const logtoCode = z.string().trim().regex(/^\d{4,8}$/, 'Please enter the verification code.');

export const logtoEmailCodeSendSchema = z.object({
  email: overseasLogtoEmail,
  scene: z.enum(['register', 'reset']),
});

export const overseasLogtoEmailRegisterSchema = z.object({
  email: overseasLogtoEmail,
  code: logtoCode,
  password: z.string().min(8, 'Password must be at least 8 characters.').max(64, 'Password must be at most 64 characters.'),
  nickname: z.string().trim().max(30, 'Name must be at most 30 characters.').optional(),
});

export const logtoPasswordResetSchema = z.object({
  email: overseasLogtoEmail,
  code: logtoCode,
  newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(64, 'Password must be at most 64 characters.'),
});

// Logto 邮箱统一 trim + lowercase：Logto 侧邮箱不区分大小写，
// 而本地 user.email 按精确匹配查找/绑定，大小写不归一会绑不上同一账号。
const logtoEmail = z
  .string()
  .trim()
  .toLowerCase()
  .email('邮箱格式不正确')
  .max(254, '邮箱过长');

export const logtoEmailSendSchema = z.object({
  email: logtoEmail,
});

export const logtoEmailRegisterSchema = z.object({
  email: logtoEmail,
  code: z.string().trim().regex(/^\d{4,6}$/, '验证码格式不正确'),
  password: z.string().min(8, '密码至少8位').max(64, '密码最多64位'),
  nickname: z.string().trim().max(30, '昵称最多30字').optional(),
});

export type LogtoEmailRegisterInput = z.infer<typeof logtoEmailRegisterSchema>;

// 老用户邮箱恢复与短信恢复采用相同密码/验证码规则。
export const logtoForgotEmailSendSchema = z.object({
  email: z.string().trim().toLowerCase().email('邮箱格式不正确'),
  captchaVerifyParam: z.string().optional(),
});
export const logtoForgotEmailResetSchema = forgotPasswordResetSchema.omit({ phone: true }).extend({
  email: z.string().trim().toLowerCase().email('邮箱格式不正确'),
});
