import { BadGatewayException } from '@nestjs/common';
import { z } from 'zod';

const subjectCheck = z.object({
  uscc: z.string().regex(/^[0-9A-HJ-NP-RTUWXY]{18}$/), occupied: z.boolean(), truncated: z.boolean(),
  accounts: z.array(z.object({
    accountId: z.string().min(1), type: z.string().min(1), status: z.string().min(1),
    ownerUserId: z.string().min(1).nullable(), verificationId: z.string().min(1).nullable(),
    deletedAt: z.string().datetime().nullable(), quarantinedAt: z.string().datetime().nullable(),
  })).max(100),
});
export type EnterpriseSubjectCheck = z.infer<typeof subjectCheck>;
export function parseEnterpriseSubjectCheck(value: unknown, expectedUscc: string): EnterpriseSubjectCheck {
  const parsed = subjectCheck.safeParse(value);
  if (!parsed.success || parsed.data.uscc !== expectedUscc
    || parsed.data.occupied !== (parsed.data.accounts.length > 0)
    || (parsed.data.truncated && parsed.data.accounts.length !== 100)
    || new Set(parsed.data.accounts.map((a) => a.accountId)).size !== parsed.data.accounts.length) {
    throw new BadGatewayException({ code: 'ENTERPRISE_ADMIN_DEPENDENCY_UNAVAILABLE', message: '企业主体查询结果不可用', data: null });
  }
  return parsed.data;
}
