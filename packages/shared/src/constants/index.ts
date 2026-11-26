export { ErrorCode } from './error-codes';

// Token 过期时间
export const ACCESS_TOKEN_EXPIRY = '15m';
export const REFRESH_TOKEN_EXPIRY = '7d';

// 分页默认值
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// Amount unit: cents
export const CURRENCY_UNIT = 100; // $1 = 100 cents

// 密码加密
export const BCRYPT_SALT_ROUNDS = 12;

// API Key
export const API_KEY_PREFIX_LENGTH = 8;
export const MAX_API_KEYS_PER_USER = 10;

// Rate Limiting
export const RATE_LIMIT_GLOBAL = 1000; // 全局每分钟
export const RATE_LIMIT_PER_KEY = 60; // 每 Key 每分钟
export const RATE_LIMIT_PER_USER = 100; // 每用户每分钟

// 产品标识
export const CHAT_PRODUCT_SLUG = 'raytone';

// 充值协议当前版本（取协议「最后更新」日期）。国内版（authing）充值前须同意此版本，
// 后端对国内版 RECHARGE 订单按此版本强制校验并留痕；版本 bump 即强制重新同意。
// 前后端共用此常量，避免漂移。
export const RECHARGE_AGREEMENT_VERSION = '2026-06-12';

// 订阅及自动续费协议当前版本（取协议「最后更新」日期）。国内版（authing）订阅前须同意此版本，
// 后端对国内版 SUBSCRIPTION 订单按此版本强制校验并留痕；版本 bump 即强制重新同意。
export const SUBSCRIPTION_AGREEMENT_VERSION = '2026-06-16';

// 实名（个人信息核验）授权同意当前版本。真实核验模式（REALNAME_FAKE_PASS=false / 生产）下，
// 提交实名前须同意此版本的《个人信息处理授权》：后端在调阿里云核验前强制校验并留痕（IP/UA），
// 缺失或版本不符一律拒绝真实核验（PIPL 告知-同意+留痕）。版本 bump 即强制重新授权。
export const REALNAME_CONSENT_VERSION = '2026-06-15';
