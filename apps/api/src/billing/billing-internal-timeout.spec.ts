import { BillingInternalClient, resolveEffectiveTimeoutMs } from './billing-internal.client';

/**
 * 单次超时覆盖的钳制规则。
 *
 * 这个文件存在的原因：90s 这个值原本**零测试覆盖** —— 删掉调用点的实参、
 * 或不把它从 request() 下传 performRequest，全套测试都照旧全绿
 * （正是「值存在但从未流到消费点」那一类）。
 */
describe('resolveEffectiveTimeoutMs', () => {
  const DEFAULT = 10_000;

  it('没有覆盖 ⇒ 用默认值', () => {
    expect(resolveEffectiveTimeoutMs(DEFAULT)).toBe(DEFAULT);
    expect(resolveEffectiveTimeoutMs(DEFAULT, undefined)).toBe(DEFAULT);
    expect(resolveEffectiveTimeoutMs(DEFAULT, 0)).toBe(DEFAULT);
    expect(resolveEffectiveTimeoutMs(DEFAULT, -1)).toBe(DEFAULT);
    expect(resolveEffectiveTimeoutMs(DEFAULT, Number.NaN)).toBe(DEFAULT);
  });

  it('覆盖比默认小 ⇒ 不缩短默认保护', () => {
    expect(resolveEffectiveTimeoutMs(DEFAULT, 3_000)).toBe(DEFAULT);
  });

  it('企业作废用的 90s 必须真的生效（原先零覆盖）', () => {
    expect(resolveEffectiveTimeoutMs(DEFAULT, 90_000)).toBe(90_000);
  });

  it('默认值被配大到 120s 时，90s 覆盖**不得被静默忽略**，而是取默认的 120s 上限内值', () => {
    // ⚠️ 原实现是「只在大于默认值时生效」⇒ 这里会静默回落到 120s，
    // 而 120s ≥ 执行租约(120s) ⇒ 活跃请求期间就能被接管、重复回收。
    // 钳制之后上界被 100s 兜住。
    expect(resolveEffectiveTimeoutMs(120_000, 90_000)).toBe(100_000);
  });

  it('任何覆盖都不得越过租约留出的上界（100s）', () => {
    expect(resolveEffectiveTimeoutMs(DEFAULT, 200_000)).toBe(100_000);
    expect(resolveEffectiveTimeoutMs(DEFAULT, 119_999)).toBe(100_000);
  });

  it('跨仓不等式：billing 事务上界(70s) + maxWait(10s) < 90s < 租约(120s)', () => {
    const billingTxCeiling = 70_000;
    const maxWait = 10_000;
    const http = resolveEffectiveTimeoutMs(DEFAULT, 90_000);
    const lease = 120_000;
    expect(billingTxCeiling + maxWait).toBeLessThan(http);
    expect(http).toBeLessThan(lease);
  });
});

/**
 * 接线断言：override 必须真的**流到** AbortSignal.timeout。
 *
 * 只测上面那个纯函数是不够的 —— 变异实测：把 request() 里的 timeoutMsOverride 不下传
 * performRequest，纯函数的 6 条断言照旧全绿，而生产行为回落成 10s（这正是
 * 「值存在但从未流到消费点」那一类缺陷）。
 */
describe('request() 把单次超时接到实际 deadline 上', () => {
  const OLD_FETCH = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = OLD_FETCH;
    jest.restoreAllMocks();
  });

  function buildClient(envTimeout?: string) {
    const config = {
      get: (key: string) => {
        if (key === 'BILLING_SERVICE_URL') return 'http://billing.local/api/internal/billing/admin';
        if (key === 'USER_TO_BILLING_TOKEN') return 'tkn';
        if (key === 'INTERNAL_SERVICE_TIMEOUT_MS') return envTimeout;
        return undefined;
      },
    };
    return new BillingInternalClient(config as never);
  }

  it.each([
    ['默认 10s + 覆盖 90s ⇒ 90s', undefined, 90_000, 90_000],
    ['不传覆盖 ⇒ 默认 10s', undefined, undefined, 10_000],
    ['默认被配成 120s + 覆盖 90s ⇒ 钳到 100s 上界', '120000', 90_000, 100_000],
  ])('%s', async (_label, envTimeout, override, expected) => {
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    globalThis.fetch = jest.fn(async () => new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as never;

    await buildClient(envTimeout as string | undefined)
      .request('POST', '/x', undefined, {}, override as number | undefined);

    expect(timeoutSpy).toHaveBeenCalledWith(expected);
  });
});
