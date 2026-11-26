import { BadGatewayException } from '@nestjs/common';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { z } from 'zod';
const id = z.string().min(1).max(128), date = z.string().datetime().nullable();
const member = z.object({ userId: id, role: z.string(), status: z.string() }).nullable();
const schema = z.object({ verificationId: id, accountId: id, tenantId: id, ownerUserId: id,
  observedAt: z.string().datetime(), tombstoned: z.boolean(), accountCount: z.number().int().nonnegative(), walletExists: z.boolean(),
  account: z.object({ id, type: z.string(), status: z.string(), verificationId: id.nullable(), ownerUserId: id.nullable(),
    uscc: z.string().nullable(), deletedAt: date, quarantinedAt: date }).nullable(), ownerMember: member, tenantMember: member,
  tenant: z.object({ id, type: z.string(), status: z.string(), deletedAt: date, ownerUserId: id, billingAccountId: id.nullable() }).nullable() });
export type EnterpriseProofInput = { verificationId: string; accountId: string; tenantId: string; ownerUserId: string };
export type EnterpriseProvisioningProof = z.infer<typeof schema>;
export function parseEnterpriseProof(value: unknown, expected: EnterpriseProofInput): EnterpriseProvisioningProof {
  const result = schema.safeParse(value);
  if (!result.success || Object.entries(expected).some(([key, val]) => result.data[key as keyof EnterpriseProofInput] !== val)
    || (result.data.walletExists && !result.data.account) || (result.data.account && result.data.account.id !== expected.accountId)
    || (result.data.account?.verificationId === expected.verificationId && result.data.accountCount === 0)
    || (result.data.ownerMember && !result.data.account) || (result.data.tenantMember && !result.data.tenant)
    || (result.data.tenant && result.data.tenant.id !== expected.tenantId)
    || (result.data.ownerMember && result.data.ownerMember.userId !== expected.ownerUserId)
    || (result.data.tenantMember && result.data.tenantMember.userId !== expected.ownerUserId)) {
    throw new BadGatewayException({ code: E.BILLING_UNAVAILABLE, message: '开通资源证明不可用', data: null });
  }
  return result.data;
}
export function proofComplete(p: EnterpriseProvisioningProof, uscc: string): boolean {
  return !p.tombstoned && p.accountCount === 1 && p.walletExists && p.account?.type === 'enterprise'
    && p.account.status === 'active' && !p.account.deletedAt && !p.account.quarantinedAt
    && p.account.verificationId === p.verificationId && p.account.ownerUserId === p.ownerUserId && p.account.uscc === uscc
    && p.ownerMember?.role === 'owner' && p.ownerMember.status === 'active'
    && p.tenant?.type === 'enterprise' && p.tenant.status === 'active' && !p.tenant.deletedAt
    && p.tenant.ownerUserId === p.ownerUserId && p.tenant.billingAccountId === p.accountId
    && p.tenantMember?.role === 'owner' && p.tenantMember.status === 'active';
}
