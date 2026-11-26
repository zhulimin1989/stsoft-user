import { BadGatewayException, Injectable, NotFoundException } from '@nestjs/common';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';
import { DecimalLike, usdNumber } from '../billing/money';

/**
 * User-facing model catalog DTO. Sanitized — internal admin-only flags
 * (isActive, raw modelName uniqueness, etc.) are not exposed; pricing is
 * surfaced because users need it to make a model selection.
 */
export interface ModelCatalogItem {
  id: string;
  modelName: string;
  displayName: string;
  provider: string | null;
  modelId: string | null;
  description: string | null;
  inputModalities: string[];
  outputModalities: string[];
  contextLength: number | null;
  maxOutputTokens: number | null;
  providerLogo: string | null;
  displayOrder: number;
  releaseAt: Date | null;
  tags: string[];
  supportedFeatures: string[];
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number | null;
  cacheWritePrice: number | null;
  cacheWrite5minPrice: number | null;
  cacheWrite1hPrice: number | null;
  batchDiscount: number | null;
  basePricing: ModelCatalogPricing;
  effectivePricing: ModelCatalogPricing;
  /**
   * OFF_PEAK 时段档（me/time-based-pricing.md v13.4）：billing 按 PAYG 政策算好的
   * 空闲四维实际价 + 高峰窗口（其余时间=空闲，Asia/Shanghai，左闭右开）。
   * **成对下发或成对 null**（billing 侧保证与计费端同一解析），user 不自行判定时段。
   */
  offPeakPricing: OffPeakPricing | null;
  offPeakSchedule: BandScheduleWindow[] | null;
}

export interface ModelCatalogPricing {
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number | null;
  cacheWritePrice: number | null;
}

export interface OffPeakPricing {
  inputPricePerMToken: number;
  outputPricePerMToken: number;
  cachedInputPrice: number;
  cacheWritePrice: number;
}

export interface BandScheduleWindow {
  days: number[];
  start: string;
  end: string;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function inferProvider(modelName: string): string {
  const normalized = modelName.toLowerCase();
  if (normalized.startsWith('gpt-') || normalized.startsWith('o1') || normalized.startsWith('o3')) return 'openai';
  if (normalized.startsWith('claude-')) return 'anthropic';
  if (normalized.startsWith('deepseek-')) return 'deepseek';
  if (normalized.startsWith('glm-')) return 'zhipu';
  if (normalized.startsWith('minimax') || normalized.startsWith('mini-max') || normalized.startsWith('abab')) return 'minimax';
  if (normalized.startsWith('kimi-')) return 'moonshot';
  if (normalized.includes('qwen')) return 'qwen';
  if (normalized.includes('gemini')) return 'google';
  return 'other';
}

function normalizeProvider(provider: string | null | undefined, modelName: string): string {
  const normalized = provider?.trim().toLowerCase();
  if (!normalized || normalized === 'other' || normalized === 'unknown') {
    return inferProvider(modelName);
  }
  return normalized;
}

type ModelPricingCatalogRow = {
  id: string;
  modelName: string;
  displayName?: string | null;
  inputPricePerMToken: DecimalLike;
  outputPricePerMToken: DecimalLike;
  isActive: boolean;
  provider: string | null;
  modelId: string | null;
  description: string | null;
  inputModalities: string | null;
  outputModalities: string | null;
  contextLength: number | null;
  maxOutputTokens: number | null;
  providerLogo: string | null;
  displayOrder: number;
  releaseAt: Date | string | null;
  tags: string | null;
  supportedFeatures: string | null;
  cachedInputPrice: DecimalLike | null;
  cacheWrite5minPrice: DecimalLike | null;
  cacheWrite1hPrice: DecimalLike | null;
  batchDiscount: number | null;
};

type PaygPricingBucket = {
  input?: DecimalLike | null;
  cached?: DecimalLike | null;
  cacheWrite?: DecimalLike | null;
  output?: DecimalLike | null;
};

type PaygModelPricingRow = {
  modelName?: unknown;
  modelActive?: boolean | null;
  availability?: {
    active?: boolean | null;
    visible?: boolean | null;
  } | null;
  base?: PaygPricingBucket | null;
  effective?: PaygPricingBucket | null;
  offPeakEffective?: {
    input?: number | null;
    cached?: number | null;
    cacheWrite?: number | null;
    output?: number | null;
  } | null;
  offPeakSchedule?: unknown;
};

@Injectable()
export class ModelCatalogService {
  constructor(private readonly billingInternal: BillingProvisioningClient) {}

  /**
   * Public list. With a productId, product model availability decides which
   * models are visible; without product context, return the active platform
   * model directory.
   */
  async list(filter?: {
    provider?: string;
    tag?: string;
    productId?: string;
  }): Promise<ModelCatalogItem[]> {
    const [rows, paygPricingByModel] = await Promise.all([
      this.listCatalogRows(filter?.provider),
      this.loadPaygPricingByModel(filter?.productId),
    ]);

    const productScoped = Boolean(filter?.productId?.trim());
    let items = rows
      .filter((row) => !productScoped || paygPricingByModel.has(row.modelName))
      .map((row) => this.toDto(row, paygPricingByModel.get(row.modelName)));

    if (filter?.tag) {
      const needle = filter.tag;
      items = items.filter((it) => it.tags.includes(needle));
    }

    return items;
  }

  /**
   * Public get-one. Product-scoped requests require an active, visible product
   * model availability row.
   */
  async getOne(
    idOrName: string,
    options?: { productId?: string },
  ): Promise<ModelCatalogItem> {
    const [rows, paygPricingByModel] = await Promise.all([
      this.listCatalogRows(),
      this.loadPaygPricingByModel(options?.productId),
    ]);
    const row = rows.find((item) => item.id === idOrName || item.modelName === idOrName);
    const productScoped = Boolean(options?.productId?.trim());
    if (!row || (productScoped && !paygPricingByModel.has(row.modelName))) {
      throw new NotFoundException(`模型 "${idOrName}" 未找到或未对当前产品可见`);
    }
    return this.toDto(row, paygPricingByModel.get(row.modelName));
  }

  private toDto(row: {
    id: string;
    modelName: string;
    displayName?: string | null;
    inputPricePerMToken: DecimalLike;
    outputPricePerMToken: DecimalLike;
    provider: string | null;
    modelId: string | null;
    description: string | null;
    inputModalities: string | null;
    outputModalities: string | null;
    contextLength: number | null;
    maxOutputTokens: number | null;
    providerLogo: string | null;
    displayOrder: number;
    releaseAt: Date | string | null;
    tags: string | null;
    supportedFeatures: string | null;
    cachedInputPrice: DecimalLike | null;
    cacheWrite5minPrice: DecimalLike | null;
    cacheWrite1hPrice: DecimalLike | null;
    batchDiscount: number | null;
  }, paygPricing?: PaygModelPricingRow): ModelCatalogItem {
    const cacheWrite5minPrice = row.cacheWrite5minPrice == null ? null : usdNumber(row.cacheWrite5minPrice);
    const cacheWrite1hPrice = row.cacheWrite1hPrice == null ? null : usdNumber(row.cacheWrite1hPrice);
    const inputModalities = parseJsonArray(row.inputModalities);
    const outputModalities = parseJsonArray(row.outputModalities);
    const basePricing = this.resolveBasePricing(row, paygPricing);
    const effectivePricing = this.resolveEffectivePricing(basePricing, paygPricing);
    return {
      id: row.id,
      modelName: row.modelName,
      displayName: row.displayName?.trim() || row.modelId?.trim() || row.modelName,
      provider: normalizeProvider(row.provider, row.modelName),
      modelId: row.modelId,
      description: row.description,
      inputModalities: inputModalities.length > 0 ? inputModalities : ['text'],
      outputModalities: outputModalities.length > 0 ? outputModalities : ['text'],
      contextLength: row.contextLength,
      maxOutputTokens: row.maxOutputTokens,
      providerLogo: row.providerLogo,
      displayOrder: row.displayOrder,
      releaseAt: typeof row.releaseAt === 'string' ? new Date(row.releaseAt) : row.releaseAt,
      tags: parseJsonArray(row.tags),
      supportedFeatures: parseJsonArray(row.supportedFeatures),
      inputPricePerMToken: effectivePricing.inputPricePerMToken,
      outputPricePerMToken: effectivePricing.outputPricePerMToken,
      cachedInputPrice: effectivePricing.cachedInputPrice,
      cacheWritePrice: effectivePricing.cacheWritePrice,
      cacheWrite5minPrice,
      cacheWrite1hPrice,
      batchDiscount: row.batchDiscount,
      basePricing,
      effectivePricing,
      ...this.resolveOffPeak(paygPricing),
    };
  }

  /**
   * 时段档字段透传：仅当 billing 下发的 offPeakEffective 四价完整且窗口合法时成对透出，
   * 否则成对 null（脏数据不得出现"页面显示空闲价、实际按高峰价收费"）。
   */
  private resolveOffPeak(paygPricing?: PaygModelPricingRow): {
    offPeakPricing: OffPeakPricing | null;
    offPeakSchedule: BandScheduleWindow[] | null;
  } {
    const effective = paygPricing?.offPeakEffective;
    const schedule = this.parseSchedule(paygPricing?.offPeakSchedule);
    if (
      !effective || !schedule
      || effective.input == null || effective.output == null
      || effective.cached == null || effective.cacheWrite == null
    ) {
      return { offPeakPricing: null, offPeakSchedule: null };
    }
    return {
      offPeakPricing: {
        inputPricePerMToken: effective.input,
        outputPricePerMToken: effective.output,
        cachedInputPrice: effective.cached,
        cacheWritePrice: effective.cacheWrite,
      },
      offPeakSchedule: schedule,
    };
  }

  private parseSchedule(raw: unknown): BandScheduleWindow[] | null {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    const windows: BandScheduleWindow[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') return null;
      const { days, start, end } = item as Record<string, unknown>;
      if (
        !Array.isArray(days) || days.length === 0
        || typeof start !== 'string' || typeof end !== 'string'
      ) {
        return null;
      }
      windows.push({ days: days.map(Number), start, end });
    }
    return windows;
  }

  private resolveBasePricing(
    row: {
      inputPricePerMToken: DecimalLike;
      outputPricePerMToken: DecimalLike;
      cachedInputPrice: DecimalLike | null;
      cacheWrite5minPrice: DecimalLike | null;
      cacheWrite1hPrice: DecimalLike | null;
    },
    paygPricing?: PaygModelPricingRow,
  ): ModelCatalogPricing {
    const base = paygPricing?.base ?? null;
    return {
      inputPricePerMToken: this.priceOrFallback(base?.input, usdNumber(row.inputPricePerMToken)),
      outputPricePerMToken: this.priceOrFallback(base?.output, usdNumber(row.outputPricePerMToken)),
      cachedInputPrice: this.nullablePriceOrFallback(
        base?.cached,
        row.cachedInputPrice == null ? null : usdNumber(row.cachedInputPrice),
      ),
      cacheWritePrice: this.nullablePriceOrFallback(
        base?.cacheWrite,
        row.cacheWrite5minPrice == null && row.cacheWrite1hPrice == null
          ? null
          : usdNumber(row.cacheWrite5minPrice ?? row.cacheWrite1hPrice),
      ),
    };
  }

  private resolveEffectivePricing(
    basePricing: ModelCatalogPricing,
    paygPricing?: PaygModelPricingRow,
  ): ModelCatalogPricing {
    const effective = paygPricing?.effective ?? null;
    return {
      inputPricePerMToken: this.priceOrFallback(
        effective?.input,
        basePricing.inputPricePerMToken,
      ),
      outputPricePerMToken: this.priceOrFallback(
        effective?.output,
        basePricing.outputPricePerMToken,
      ),
      cachedInputPrice: this.nullablePriceOrFallback(
        effective?.cached,
        basePricing.cachedInputPrice,
      ),
      cacheWritePrice: this.nullablePriceOrFallback(
        effective?.cacheWrite,
        basePricing.cacheWritePrice,
      ),
    };
  }

  private priceOrFallback(value: DecimalLike | null | undefined, fallback: number): number {
    return value == null ? fallback : usdNumber(value);
  }

  private nullablePriceOrFallback(
    value: DecimalLike | null | undefined,
    fallback: number | null,
  ): number | null {
    return value == null ? fallback : usdNumber(value);
  }

  private async listCatalogRows(provider?: string): Promise<ModelPricingCatalogRow[]> {
    const rows = await this.billingInternal.listModelPricing();
    if (!Array.isArray(rows)) {
      throw new BadGatewayException('billing model pricing response malformed');
    }
    return (rows as ModelPricingCatalogRow[])
      .filter((row) => row.isActive)
      .filter((row) => !provider || row.provider === provider)
      .sort((a, b) => (
        a.displayOrder === b.displayOrder
          ? a.modelName.localeCompare(b.modelName)
          : a.displayOrder - b.displayOrder
      ));
  }

  private async loadPaygPricingByModel(productId?: string): Promise<Map<string, PaygModelPricingRow>> {
    const normalizedProductId = productId?.trim();
    if (!normalizedProductId) return new Map();

    try {
      const payload = await this.billingInternal.listPaygModelPricing(normalizedProductId);
      const items = (payload as { items?: unknown })?.items;
      if (!Array.isArray(items)) return new Map();
      return new Map(
        items
          .filter((item): item is PaygModelPricingRow => (
            Boolean(item)
            && typeof item === 'object'
            && typeof (item as PaygModelPricingRow).modelName === 'string'
            && (item as PaygModelPricingRow).modelActive !== false
            && (item as PaygModelPricingRow).availability?.active !== false
            && (item as PaygModelPricingRow).availability?.visible === true
            // billing 的价格投影层对"仍在生效的历史遗留覆盖价"做了 fail-closed（effective=null +
            // pricingReason=LEGACY_OVERRIDE_DETECTED）。这里**必须整条丢弃**：若继续下发，
            // 下游会 `effective ?? base` 回落到基础价，而实际扣费按覆盖价 ⇒ 展示价≠扣费价。
            // 宁可该模型暂时不展示，也不展示错价（设计稿 §1.5b）。
            && (item as { pricingReason?: string | null }).pricingReason !== 'LEGACY_OVERRIDE_DETECTED'
          ))
          .map((item) => [String(item.modelName), item]),
      );
    } catch {
      return new Map();
    }
  }
}
