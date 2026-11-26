import { parseEnterpriseProof, proofComplete, EnterpriseProvisioningProof } from './enterprise-provisioning-proof';
const input = { verificationId: 'v', accountId: 'a', tenantId: 't', ownerUserId: 'u' };
const complete = (): EnterpriseProvisioningProof => ({ ...input, observedAt: new Date().toISOString(), tombstoned: false, accountCount: 1, walletExists: true,
  account: { id: 'a', type: 'enterprise', status: 'active', verificationId: 'v', ownerUserId: 'u', uscc: '91110000AAAAAAAAAA', deletedAt: null, quarantinedAt: null },
  ownerMember: { userId: 'u', role: 'owner', status: 'active' }, tenantMember: { userId: 'u', role: 'owner', status: 'active' },
  tenant: { id: 't', type: 'enterprise', status: 'active', ownerUserId: 'u', billingAccountId: 'a', deletedAt: null } });
it('requires actual complete resource facts rather than create/replay receipt flags', () => {
  expect(proofComplete(parseEnterpriseProof(complete(), input), '91110000AAAAAAAAAA')).toBe(true);
  expect(() => parseEnterpriseProof({ ...input, walletCreated: true, ownerMemberCreated: true, attached: true }, input)).toThrow();
});
it.each([
  { walletExists: false }, { tombstoned: true }, { accountCount: 2 }, { ownerMember: null }, { tenantMember: null },
  { account: { ...complete().account!, ownerUserId: 'other' } }, { tenant: { ...complete().tenant!, billingAccountId: 'other' } },
  { account: { ...complete().account!, deletedAt: new Date().toISOString() } }, { tenant: { ...complete().tenant!, status: 'suspended' } },
])('never treats incomplete resources as successful: %j', change => {
  expect(proofComplete(parseEnterpriseProof({ ...complete(), ...change }, input), '91110000AAAAAAAAAA')).toBe(false);
});
it.each([
  null, {}, { ...complete(), accountId: 'different' }, { ...complete(), walletExists: 'true' }, { ...complete(), account: null },
  { ...complete(), accountCount: 0 }, { ...complete(), tenant: null }, { ...complete(), observedAt: 'invalid' },
  { ...complete(), ownerMember: { userId: 'different', role: 'owner', status: 'active' } },
])('refuses malformed, truncated or contradictory dependency responses: %j', response => {
  expect(() => parseEnterpriseProof(response, input)).toThrow('开通资源证明不可用');
});
