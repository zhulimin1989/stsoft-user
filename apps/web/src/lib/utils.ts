import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { maskMainlandPhone } from "@ruidong/shared"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** 手机号脱敏：138****5678。兼容历史 +86/86 格式，其余原样返回。 */
export function maskPhone(phone?: string | null): string {
  const p = (phone ?? "").trim()
  return maskMainlandPhone(p) ?? p
}

/** 邮箱脱敏：m***@gmail.com。非邮箱格式原样返回。 */
export function maskEmail(email?: string | null): string {
  const e = (email ?? "").trim();
  const at = e.indexOf("@");
  if (at <= 1) return e;
  return `${e[0]}***${e.slice(at)}`;
}

/** 企业名称脱敏：深圳软通****有限公司。少于 8 字则前 2 + 后 2 其余打码。 */
export function maskEnterpriseName(name?: string | null): string {
  const n = (name ?? "").trim();
  if (n.length < 3) return n;
  if (n.length < 8) return `${n.slice(0, 2)}****${n.slice(-2)}`;
  return `${n.slice(0, 4)}****${n.slice(-4)}`;
}

/** 统一社会信用代码脱敏：91440300********。少于 12 位原样返回。 */
export function maskUscc(uscc?: string | null): string {
  const u = (uscc ?? "").trim();
  if (u.length < 12) return u;
  return `${u.slice(0, 8)}********`;
}
