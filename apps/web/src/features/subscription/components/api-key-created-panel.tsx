import { Copy, CopyCheck } from "lucide-react";
import { getPublicApiBaseUrl } from "@/features/auth/auth-config";

export function apiKeyBundle(key: string) {
  // 公网网关 Base URL（运行时下发 → env → 默认，带 /v1）；明文 key 仅创建时展示一次。
  return `Base URL: ${getPublicApiBaseUrl()}\nAPI Key: ${key}`;
}

interface ApiKeyCreatedPanelProps {
  plainKey: string;
  title: string;
  description: string;
  copyLabel: string;
  copied: boolean;
  /** 收到的是 Base URL + key 的完整 bundle 文本，由调用方负责写入剪贴板并切换 copied 态。 */
  onCopy: (bundle: string) => void;
}

/**
 * 创建成功后的明文 key 一次性展示面板（纯 UI）。
 * 自营套餐页（专属 Key 区块）与转售页复用，行为差异留在各自页面。
 */
export function ApiKeyCreatedPanel({
  plainKey,
  title,
  description,
  copyLabel,
  copied,
  onCopy,
}: ApiKeyCreatedPanelProps) {
  return (
    <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-emerald-800">{title}</p>
          <p className="mt-1 text-xs leading-5 text-emerald-700">{description}</p>
        </div>
        <button
          type="button"
          className="api-btn border-emerald-300 bg-white"
          onClick={() => onCopy(apiKeyBundle(plainKey))}
        >
          {copied ? <CopyCheck className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copyLabel}
        </button>
      </div>
      <code className="mt-3 block break-all rounded-md border border-emerald-200 bg-white px-3 py-2 text-xs leading-5 text-[#0A0F1A]">
        {plainKey}
      </code>
    </div>
  );
}
