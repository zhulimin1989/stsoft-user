import { BillingEnterpriseAccountClient } from './billing-provisioning.client';

/**
 * 复合回收调用**必须**带上放宽后的超时。
 *
 * 存在原因：删掉那个第 5 个实参，全套测试原本照旧全绿 ⇒ P1-1 白修（回落 10s，
 * 而 billing 侧事务上界是 70s ⇒ 每次稍具规模的回收都会给运营报 502）。
 */
describe('voidEnterpriseProvisioning 的超时', () => {
  it('必须以 90s 覆盖调用（而不是内部默认的 10s）', async () => {
    const request = jest.fn().mockResolvedValue({ accountCount: 0, accounts: [] });
    const client = new BillingEnterpriseAccountClient({ request } as never);

    await client.voidEnterpriseProvisioning({ verificationId: 'v1', reason: 'r' });

    expect(request).toHaveBeenCalledTimes(1);
    const args = request.mock.calls[0];
    expect(args[0]).toBe('POST');
    expect(args[1]).toBe('/enterprise-accounts/void-provisioning');
    // 第 5 个实参就是单次超时覆盖。
    expect(args[4]).toBe(90_000);
  });

  it('只读的 reconcile 不放宽超时（它是探针，必须快速失败）', async () => {
    const request = jest.fn().mockResolvedValue({});
    const client = new BillingEnterpriseAccountClient({ request } as never);
    await client.reconcileEnterpriseProvisioning('v1');
    expect(request.mock.calls[0][4]).toBeUndefined();
  });
});
