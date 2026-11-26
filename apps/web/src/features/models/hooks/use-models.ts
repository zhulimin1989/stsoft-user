import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { resolveCurrentPaygProduct } from "@/lib/product-context";
import {
  fromCatalog,
  fromLite,
  type ModelCatalogItem,
  type ModelOptionLite,
  type UnifiedModel,
} from "../types";

interface UseModelsResult {
  models: UnifiedModel[];
  loading: boolean;
  error: boolean;
  source: "catalog" | "lite" | null;
}

/**
 * 优先使用 /v1/models/catalog（字段全 — provider/description/tags/contextLength；公开接口），
 * 若返回空数组（运营尚未在 admin 发布 catalog）→ fallback 到 /apikeys/models?productId=…
 * （与 catalog 同一产品可见口径）。
 */
export function useModels(): UseModelsResult {
  const [models, setModels] = useState<UnifiedModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [source, setSource] = useState<"catalog" | "lite" | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const product = await resolveCurrentPaygProduct();
        const productQuery = product?.id
          ? `?productId=${encodeURIComponent(product.id)}`
          : "";
        // 1. 尝试 catalog（详细字段）
        const catalogResp = await api
          .get<{ items: ModelCatalogItem[] }>(`/v1/models/catalog${productQuery}`)
          .catch(() => null);

        if (catalogResp && Array.isArray(catalogResp.items) && catalogResp.items.length > 0) {
          if (active) {
            setModels(catalogResp.items.map(fromCatalog));
            setSource("catalog");
            setLoading(false);
          }
          return;
        }

        // 2. fallback /apikeys/models（同样带 productId，避免与 catalog 可见集合漂移）
        const liteResp = await api.get<ModelOptionLite[]>(
          `/apikeys/models${productQuery}`,
        );
        if (active) {
          setModels((liteResp ?? []).map(fromLite));
          setSource("lite");
          setLoading(false);
        }
      } catch (e) {
        if (active) {
          if (import.meta.env.DEV) console.warn("[useModels] failed:", e);
          setError(true);
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  return { models, loading, error, source };
}
