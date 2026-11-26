import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

interface Sample {
  lang: string;
  label: string;
  code: string;
}

interface Props {
  samples: Sample[];
  defaultLang?: string;
}

export function CodeTabs({ samples, defaultLang }: Props) {
  const [active, setActive] = useState(defaultLang ?? samples[0]?.lang);
  const [copied, setCopied] = useState(false);
  const current = samples.find((s) => s.lang === active) ?? samples[0];

  function handleCopy() {
    if (!current) return;
    navigator.clipboard.writeText(current.code).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (!current) return null;

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-[#E7E1D7] bg-muted/30">
      <div className="flex items-center justify-between border-b border-[#E7E1D7] bg-muted/60">
        <div className="flex">
          {samples.map((s) => (
            <button
              key={s.lang}
              type="button"
              onClick={() => setActive(s.lang)}
              className={cn(
                "border-b-2 px-3 py-1.5 text-xs transition-colors",
                active === s.lang
                  ? "border-primary text-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="mr-2 inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          aria-label="复制代码"
        >
          {copied ? <Check className="h-3 w-3 text-chart-3" /> : <Copy className="h-3 w-3" />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[12px] leading-relaxed text-foreground">
        <code>{current.code}</code>
      </pre>
    </div>
  );
}
