import { BillingEnterpriseAccountClient } from './billing-provisioning.client';
import { parseEnterpriseSubjectCheck } from './enterprise-subject-check';

describe('Billing subject preflight contract', () => {
  const uscc = '91110000AAAAAAAAAA';
  const clear = { uscc, occupied: false, truncated: false, accounts: [] };
  it('uses POST with the code in the body and validates the response', async () => {
    const internal = { request: jest.fn().mockResolvedValue(clear) };
    await expect(new BillingEnterpriseAccountClient(internal as never).checkEnterpriseSubject(uscc)).resolves.toEqual(clear);
    expect(internal.request).toHaveBeenCalledWith('POST', '/enterprise-accounts/subject-check', undefined, { uscc });
  });
  it.each([null, {}, { ...clear, occupied: true }, { ...clear, truncated: true }, { ...clear, uscc: '91110000BBBBBBBBBB' }])('does not treat malformed or contradictory responses as free', (value) => {
    expect(() => parseEnterpriseSubjectCheck(value, uscc)).toThrow('企业主体查询结果不可用');
  });
  it('propagates dependency failures and rejects a noncanonical input before calling Billing', async () => {
    const internal = { request: jest.fn().mockRejectedValue(new Error('unavailable')) };
    const client = new BillingEnterpriseAccountClient(internal as never);
    await expect(client.checkEnterpriseSubject(uscc)).rejects.toThrow('unavailable');
    await expect(client.checkEnterpriseSubject(uscc.toLowerCase())).rejects.toThrow('Canonical');
    expect(internal.request).toHaveBeenCalledTimes(1);
  });
});
