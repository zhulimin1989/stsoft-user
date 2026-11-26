import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { api } from '@/lib/api-client';
import { fetchApiUsageItems } from '@/features/workspace/api-usage';
import BillingDomesticPage from '../billing-domestic';
import BillingInternationalPage from '../billing-international';

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }));
vi.mock('@/lib/product-context', () => ({
  resolveCurrentPaygProduct: vi.fn(async () => ({ id: 'payg' })),
}));
vi.mock('@/features/auth/auth-config', () => ({
  getRuntimePlatformConfig: () => ({ currency: 'CNY' }),
}));
vi.mock('@/features/tenant/tenant-context', () => ({ useOptionalTenantContext: () => null }));

// Billing 是可见性权威：保留后端返回的零 token 扣费/分配/成本记录，前端不能再按 token 裁剪。
const items = [
  {
    id: 'charged-zero', source: 'api_key', apiKeyId: 'key-1', model: 'charged-model',
    promptTokens: 0, completionTokens: 0, totalTokens: 0, costCents: 0,
    costAmount: '0.000000000002', paymentDeductionAmount: '0.000000000001',
    voucherDeductionAmount: '0.000000000001', createdAt: '2026-10-01T00:00:00Z',
  },
  {
    id: 'provider-cost-zero', source: 'api_key', apiKeyId: 'key-1', model: 'provider-cost-model',
    promptTokens: 0, completionTokens: 0, totalTokens: 0, costCents: 0,
    costAmount: '0', paymentDeductionAmount: '0', voucherDeductionAmount: '0',
    createdAt: '2026-10-01T00:00:01Z',
  },
];

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage('zh');
  vi.mocked(api.get).mockImplementation(async (path) => {
    const url = new URL(path, 'http://portal.test');
    if (url.pathname === '/apikeys') return [{ id: 'key-1', name: 'Visible Key' }];
    if (url.pathname === '/billing/credits-summary') return {};
    if (url.pathname === '/billing/token-usage-period-summary-v2') return { items: [] };
    if (url.pathname === '/billing/token-usage-summary') return {
      items: items.map(item => ({ ...item, date: '2026-10-01', apiKeyName: 'Visible Key', calls: 1 })),
      total: 2, page: 1, pageSize: 20, totalPages: 1,
    };
    if (url.pathname === '/billing/token-usage') return { items, total: 2, totalPages: 1 };
    throw new Error(`Unexpected request: ${path}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ['domestic', BillingDomesticPage], ['international', BillingInternationalPage],
] as const)('%s billing visibility', (_region, Page) => {
  it('renders the filtered server groups and preserves zero-token financial rows in CSV', async () => {
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:billing-test');
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    });
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    render(<MemoryRouter><Page /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: '请求明细' }));
    expect(await screen.findByText('charged-model')).toBeInTheDocument();
    expect(screen.getByText('provider-cost-model')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '导出' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '导出' }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const csv = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Request ID,Model,Created At,API Key Name,API Key ID,Input Tokens,Output Tokens,Cache Read Tokens,Cache Write Tokens,Total Tokens');
    expect(lines[1]).toContain('charged-zero,charged-model,');
    expect(lines[1]).toContain(',Visible Key,key-1,0,0,0,0,0,0.000000000002,0.000000000001,0.000000000001');
    expect(lines[2]).toContain('provider-cost-zero,provider-cost-model,');
    expect(downloads[0]).toMatch(/^billing_requests_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.csv$/);
    const requests = vi.mocked(api.get).mock.calls.map(([path]) => new URL(path, 'http://portal.test'));
    const list = requests.find(url => url.pathname === '/billing/token-usage-summary')!;
    const exported = requests.find(url => url.pathname === '/billing/token-usage')!;
    for (const field of ['startDate', 'endDate', 'productId']) {
      expect(exported.searchParams.get(field)).toBe(list.searchParams.get(field));
    }
  });
});

it('traverses the filtered server pages without dropping zero-token records or truncating export', async () => {
  vi.mocked(api.get)
    .mockResolvedValueOnce({ items: [items[0]], total: 2, totalPages: 2 })
    .mockResolvedValueOnce({ items: [items[1]], total: 2, totalPages: 2 });
  expect(await fetchApiUsageItems({ startDate: '2026-10-01', endDate: '2026-10-01', pageSize: 1 })).toEqual(items);
  expect(vi.mocked(api.get).mock.calls.map(([path]) => new URL(path, 'http://portal.test').searchParams.get('page'))).toEqual(['1', '2']);
});
