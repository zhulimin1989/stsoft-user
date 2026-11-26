/**
 * ModelCatalogService unit tests
 *
 * Coverage targets:
 *   - list() filters platform catalog by isActive=true
 *   - product-scoped list() filters by ProductModelAvailability visibility
 *   - list() returns sanitized DTOs (no isActive / no isPublished leak)
 *   - list() supports provider + tag filtering
 *   - getOne() rejects missing or product-hidden rows with NotFoundException
 *   - JSON-array fields (modalities, tags, supportedFeatures) parse safely
 *   - Malformed JSON in DB → empty array (graceful degradation)
 */

import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { ModelCatalogService } from './model-catalog.service';
import { BillingProvisioningClient } from '../billing/billing-provisioning.client';

const baseRow = {
  id: 'mp_1',
  modelName: 'gpt-4o',
  displayName: 'GPT-4o 用户版',
  inputPricePerMToken: 2.5,
  outputPricePerMToken: 10,
  isActive: true,
  isPublished: true,
  provider: 'openai',
  modelId: 'openai/gpt-4o',
  description: '## GPT-4o',
  inputModalities: JSON.stringify(['text', 'image']),
  outputModalities: JSON.stringify(['text']),
  contextLength: 128_000,
  maxOutputTokens: 16_384,
  providerLogo: 'https://example.com/openai.png',
  displayOrder: 10,
  releaseAt: new Date('2024-05-13T00:00:00Z'),
  tags: JSON.stringify(['推理', '快速']),
  supportedFeatures: JSON.stringify(['function_call', 'streaming']),
  cachedInputPrice: 1.25,
  cacheWrite5minPrice: 3.75,
  cacheWrite1hPrice: null,
  batchDiscount: 0.5,
};

describe('ModelCatalogService', () => {
  let service: ModelCatalogService;
  let billingInternal: { listModelPricing: jest.Mock; listPaygModelPricing: jest.Mock };

  beforeEach(async () => {
    billingInternal = {
      listModelPricing: jest.fn(),
      listPaygModelPricing: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        ModelCatalogService,
        { provide: BillingProvisioningClient, useValue: billingInternal },
      ],
    }).compile();

    service = moduleRef.get(ModelCatalogService);
  });

  // ─── list ────────────────────────────────────────────────────────────────

  describe('list', () => {
    it('filters by isActive=true and does not use isPublished as a catalog gate', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        baseRow,
        { ...baseRow, id: 'mp_inactive', modelName: 'inactive', isActive: false },
        { ...baseRow, id: 'mp_unpublished', modelName: 'unpublished', isPublished: false },
      ]);
      const result = await service.list();
      expect(billingInternal.listModelPricing).toHaveBeenCalledTimes(1);
      expect(result.map((item) => item.id)).toEqual(['mp_1', 'mp_unpublished']);
    });

    it('applies provider filter in memory when set', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        baseRow,
        { ...baseRow, id: 'mp_2', modelName: 'claude-3', provider: 'anthropic' },
      ]);
      const result = await service.list({ provider: 'anthropic' });
      expect(result.map((item) => item.provider)).toEqual(['anthropic']);
    });

    it('returns sanitized DTOs (no isActive / isPublished leak)', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      const result = await service.list();
      expect(result).toHaveLength(1);
      const dto = result[0] as unknown as Record<string, unknown>;
      expect(dto.isActive).toBeUndefined();
      expect(dto.isPublished).toBeUndefined();
      // sanity check: pricing IS exposed
      expect(dto.inputPricePerMToken).toBe(2.5);
      expect(dto.outputPricePerMToken).toBe(10);
      expect(dto.displayName).toBe('GPT-4o 用户版');
      expect(dto.cachedInputPrice).toBe(1.25);
      expect(dto.cacheWritePrice).toBe(3.75);
      // JSON fields parsed
      expect(dto.inputModalities).toEqual(['text', 'image']);
      expect(dto.tags).toEqual(['推理', '快速']);
      expect(dto.supportedFeatures).toEqual(['function_call', 'streaming']);
    });

    it('derives displayName from the legacy modelId storage field', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        { ...baseRow, displayName: '   ', modelId: 'GPT-4o 轻量版' },
      ]);

      const result = await service.list();

      expect(result[0].displayName).toBe('GPT-4o 轻量版');
      expect(result[0].modelName).toBe('gpt-4o');
    });

    it('丢弃价格投影被 fail-closed 的模型，不回落到基础价（LEGACY_OVERRIDE_DETECTED）', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      billingInternal.listPaygModelPricing.mockResolvedValue({
        items: [
          {
            modelName: 'gpt-4o',
            modelActive: true,
            availability: { active: true, visible: true },
            base: { input: 2.5, cached: 1.25, cacheWrite: 3.75, output: 10 },
            // billing 检出仍在生效的历史遗留覆盖价 ⇒ effective 置空并给出 reason
            effective: null,
            offPeakEffective: null,
            pricingReason: 'LEGACY_OVERRIDE_DETECTED',
          },
        ],
      });

      const result = await service.list({ productId: 'prod-payg' });

      // 该模型整条不下发（宁可不展示，也不展示与实际扣费不符的基础价）
      expect(result).toEqual([]);
    });

    it('applies PAYG effective pricing when productId is provided', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      billingInternal.listPaygModelPricing.mockResolvedValue({
        items: [
          {
            modelName: 'gpt-4o',
            modelActive: true,
            availability: { active: true, visible: true },
            base: { input: 2.5, cached: 1.25, cacheWrite: 3.75, output: 10 },
            effective: { input: 1.25, cached: 0.625, cacheWrite: 1.875, output: 5 },
          },
          {
            modelName: 'hidden-model',
            modelActive: true,
            availability: { active: true, visible: false },
            base: { input: 1, output: 1 },
            effective: { input: 1, output: 1 },
          },
        ],
      });

      const result = await service.list({ productId: 'prod-payg' });

      expect(billingInternal.listPaygModelPricing).toHaveBeenCalledWith('prod-payg');
      expect(result.map((item) => item.modelName)).toEqual(['gpt-4o']);
      expect(result[0].inputPricePerMToken).toBe(1.25);
      expect(result[0].outputPricePerMToken).toBe(5);
      expect(result[0].cachedInputPrice).toBe(0.625);
      expect(result[0].cacheWritePrice).toBe(1.875);
      expect(result[0].basePricing).toEqual({
        inputPricePerMToken: 2.5,
        outputPricePerMToken: 10,
        cachedInputPrice: 1.25,
        cacheWritePrice: 3.75,
      });
      expect(result[0].effectivePricing).toEqual({
        inputPricePerMToken: 1.25,
        outputPricePerMToken: 5,
        cachedInputPrice: 0.625,
        cacheWritePrice: 1.875,
      });
    });

    it('defaults null modality fields to text and other JSON array fields to empty arrays', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        { ...baseRow, inputModalities: null, tags: null, supportedFeatures: null, outputModalities: null },
      ]);
      const result = await service.list();
      expect(result[0].inputModalities).toEqual(['text']);
      expect(result[0].outputModalities).toEqual(['text']);
      expect(result[0].tags).toEqual([]);
      expect(result[0].supportedFeatures).toEqual([]);
    });

    it('handles malformed JSON gracefully and defaults modalities to text', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        { ...baseRow, tags: 'not-valid-json{{', inputModalities: '{notarray:true}' },
      ]);
      const result = await service.list();
      expect(result[0].tags).toEqual([]);
      expect(result[0].inputModalities).toEqual(['text']);
    });

    it('applies tag filter post-query (in-memory)', async () => {
      billingInternal.listModelPricing.mockResolvedValue([
        baseRow, // tags ['推理', '快速']
        { ...baseRow, id: 'mp_2', modelName: 'gpt-3.5', tags: JSON.stringify(['编码']) },
      ]);
      const result = await service.list({ tag: '推理' });
      expect(result).toHaveLength(1);
      expect(result[0].modelName).toBe('gpt-4o');
    });
  });

  // ─── getOne ──────────────────────────────────────────────────────────────

  describe('getOne', () => {
    it('returns DTO for active platform model', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      const result = await service.getOne('gpt-4o');
      expect(result.modelName).toBe('gpt-4o');
      expect(billingInternal.listModelPricing).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundException when row not found', async () => {
      billingInternal.listModelPricing.mockResolvedValue([]);
      await expect(service.getOne('unknown')).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when product-scoped row is not visible for that product', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      billingInternal.listPaygModelPricing.mockResolvedValue({
        items: [
          {
            modelName: 'gpt-4o',
            modelActive: true,
            availability: { active: true, visible: false },
          },
        ],
      });

      await expect(service.getOne('gpt-4o', { productId: 'prod-payg' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it('looks up by both id and modelName', async () => {
      billingInternal.listModelPricing.mockResolvedValue([baseRow]);
      await service.getOne('mp_1');
      const byName = await service.getOne('gpt-4o');
      expect(byName.id).toBe('mp_1');
    });
  });
});
