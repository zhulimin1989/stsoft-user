import { Link } from "react-router-dom";
import { Plus } from "lucide-react";
import type { ApiKeyPreview } from "../types";

interface Props {
  keys: ApiKeyPreview[];
}

export function ApiKeysPreview({ keys }: Props) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-foreground">API Keys</h3>
        <Link to="/api-keys" className="text-xs text-muted-foreground hover:text-foreground">
          查看全部 →
        </Link>
      </div>
      {keys.length === 0 ? (
        <Link
          to="/api-keys?action=create"
          className="mt-3 flex items-center justify-center gap-2 rounded-md border border-dashed border-border py-6 text-sm text-muted-foreground hover:border-primary/30 hover:text-foreground"
        >
          <Plus className="h-4 w-4" /> 新建第一个 API Key
        </Link>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {keys.slice(0, 3).map((k) => (
            <li key={k.id} className="flex items-center justify-between py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{k.name}</p>
                <p className="font-mono text-[11px] text-muted-foreground">{k.prefix}</p>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString("zh-CN") : "未使用"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
