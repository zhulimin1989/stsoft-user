import { Prisma } from '@prisma/client';
import { z } from 'zod';
const money = z.string().regex(/^-?\d+(\.\d+)?$/).nullable();
const schema = z.object({ tombstoned: z.boolean(), tombstonedAt: z.string().datetime().nullable(), accountCount: z.number().int().min(0),
  accounts: z.array(z.object({ accountId: z.string().min(1), status: z.string().min(1), deletedAt: z.string().datetime().nullable(),
    quarantinedAt: z.string().datetime().nullable(), tenantBindingCleared: z.boolean(), activeMemberCount: z.number().int().min(0), balanceUsd: money })).max(100),
  aggregate: z.object({ allBindingsCleared: z.boolean(), totalActiveMembers: z.number().int().min(0), anyAccountActive: z.boolean(),
    anyAccountSuspended: z.boolean(), anyAccountQuarantined: z.boolean(), minBalanceUsd: money }) });
export function parseEnterpriseReconcile(value: unknown) {
  const p = schema.parse(value), a = p.accounts, g = p.aggregate;
  const balances = a.flatMap(r => r.balanceUsd === null ? [] : [new Prisma.Decimal(r.balanceUsd)]);
  const minimum = balances.reduce<Prisma.Decimal | null>((m, n) => m === null || n.lt(m) ? n : m, null);
  if (p.accountCount !== a.length || new Set(a.map(r => r.accountId)).size !== a.length || p.tombstoned !== Boolean(p.tombstonedAt)
    || g.allBindingsCleared !== a.every(r => r.tenantBindingCleared) || g.totalActiveMembers !== a.reduce((n, r) => n + r.activeMemberCount, 0)
    || g.anyAccountActive !== a.some(r => ['active', 'active_pending_manual'].includes(r.status)) || g.anyAccountSuspended !== a.some(r => r.status === 'suspended')
    || g.anyAccountQuarantined !== a.some(r => Boolean(r.quarantinedAt))
    || (minimum === null ? g.minBalanceUsd !== null : g.minBalanceUsd === null || !minimum.eq(new Prisma.Decimal(g.minBalanceUsd)))) throw new Error('contradictory enterprise reconcile');
  return p;
}
