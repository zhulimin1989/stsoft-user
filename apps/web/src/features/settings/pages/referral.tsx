/**
 * 推介计划 —— 展示属于当前用户的唯一推广链接。
 *
 * 后端是**懒生成**的：billing 的 GET /user/referral-code 在该用户当前 active 活动下
 * 还没有码时，会当场生成一个 8 位 BASE32 码并落库。所以本页没有「生成」按钮 ——
 * 打开页面即拥有链接。
 *
 * 链接域名取 window.location.origin 而不是后端配置：本仓没有「前端自身域名」这类
 * env，用 origin 天然适配多环境（国内 / 海外 / UAT）且不需要发版改配置。
 * 参数名用 ?ref= —— 与 lib/attribution.ts 的采集逻辑对齐（它同时认 ref 和 referralCode）。
 *
 * 落地页用 /register 而非站点根路径：被邀请人点链接就是来注册的，直接进注册页
 * 少一跳、转化更高；与运营在 admin「生成推广链接」弹窗里填的落地页保持一致。
 * 归因不受落地路径影响 —— attribution.ts 在任何页面都读 ?ref= 并写 localStorage。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Check, Copy, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConsolePage, SectionPanel } from "@/components/layout/page-shell";
import { api, ApiError } from "@/lib/api-client";
import { copyToClipboard } from "@/lib/clipboard";

type ReferralCodeResponse = {
  code: string;
  programId: string;
};

/**
 * 「没有可用活动」和「路由/服务异常」都可能是 404，必须区分。
 *
 * 2026-09-11 真实故障：billing runtime 当时没挂 ReferralsUserController，
 * 请求返回 404 `Cannot GET /api/user/referral-code`。本页早期实现把任意 404
 * 都渲染成「当前没有正在进行的推介活动」⇒ 把「路由没挂」伪装成「数据没配」，
 * 排查时先去翻数据库、白绕一圈。
 *
 * 判据：只有后端 message 明确指向业务语义（billing 抛的是
 * NotFoundException('当前没有可用的邀请活动')）才走 noProgram 分支；
 * 其余一律按真实错误展示，并把技术细节单独显示出来供排障。
 * 故意只匹配「活动」而不是整句，以免后端改文案就退回误判。
 */
const NO_PROGRAM_HINT = /活动/;

export function isNoProgram(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404 && NO_PROGRAM_HINT.test(err.message);
}

export function buildReferralLink(origin: string, code: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/register?ref=${encodeURIComponent(code)}`;
}

export default function ReferralPage() {
  const { t } = useTranslation();
  const [code, setCode] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [noProgram, setNoProgram] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setErrorDetail(null);
    setNoProgram(false);
    try {
      // ★ api.get 已经解过 { code, message, data } 信封(lib/api-client.ts 的
      //   request() 结尾 `return data.data`),这里**不能再取一层 .data** ——
      //   2026-09-11 就是这么错的:接口明明返回 200 且 data.code 有值,
      //   前端却拿到 undefined、把成功响应渲染成「推广链接获取失败」。
      const res = await api.get<ReferralCodeResponse>("/billing/referral-code");
      setCode(res?.code ?? null);
    } catch (err) {
      if (isNoProgram(err)) {
        setNoProgram(true);
      } else {
        // 把后端原文留在 detail 里 —— 例如 `Cannot GET /api/user/referral-code`
        // 一眼就能看出是路由缺失而不是没配活动。
        setError(t("referral.loadFailed"));
        setErrorDetail(
          err instanceof ApiError
            ? `${err.status} ${err.code}: ${err.message}`
            : err instanceof Error
              ? err.message
              : String(err),
        );
      }
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const link =
    code && typeof window !== "undefined"
      ? buildReferralLink(window.location.origin, code)
      : "";

  async function handleCopy() {
    if (!link) return;
    const ok = await copyToClipboard(link);
    if (!ok) {
      setError(t("referral.copyFailed"));
      return;
    }
    setError(null);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <ConsolePage title={t("referral.title")} description={t("referral.subtitle")}>
      <SectionPanel>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-[#6B6257]">
            <RefreshCw size={14} className="animate-spin" />
            {t("referral.loading")}
          </p>
        ) : noProgram ? (
          <p className="flex items-center gap-2 text-sm text-[#6B6257]">
            <AlertCircle size={14} />
            {t("referral.noProgram")}
          </p>
        ) : code ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <span className="shrink-0 rounded-md bg-[#F1ECE3] px-3 py-2 text-sm font-medium text-[#4A423A]">
                {t("referral.linkLabel")}
              </span>
              <Input
                readOnly
                value={link}
                onFocus={(e) => e.currentTarget.select()}
                aria-label={t("referral.linkLabel")}
                className="font-mono text-sm"
              />
              <Button type="button" onClick={handleCopy} className="shrink-0">
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span className="ml-1.5">
                  {copied ? t("referral.copied") : t("referral.copy")}
                </span>
              </Button>
            </div>
            <p className="text-xs text-[#8A8073]">
              {t("referral.codeLabel")}
              <span className="ml-1 font-mono">{code}</span>
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p className="flex items-center gap-2 text-sm text-[#B4453C]">
              <AlertCircle size={14} />
              {error ?? t("referral.loadFailed")}
            </p>
            {errorDetail ? (
              <p className="font-mono text-xs text-[#8A8073]">{errorDetail}</p>
            ) : null}
            <Button type="button" variant="outline" onClick={() => void load()}>
              <RefreshCw size={14} />
              <span className="ml-1.5">{t("referral.retry")}</span>
            </Button>
          </div>
        )}
        {error && code ? (
          <p className="mt-2 text-xs text-[#B4453C]">{error}</p>
        ) : null}
      </SectionPanel>
    </ConsolePage>
  );
}
