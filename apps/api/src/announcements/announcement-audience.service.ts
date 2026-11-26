import { BadGatewayException, Injectable } from '@nestjs/common';
import { BillingInternalClient } from '../billing/billing-internal.client';
import { PrismaService } from '../prisma/prisma.service';

export type Audience = 'all' | 'plan' | 'api' | 'free';
export function selectRecipients(
  audience: string,
  users: Array<{ id: string; identity: string }>,
  segment?: string[],
): string[] {
  const matched = users
    .filter((u) => audience === 'all' || u.identity === audience)
    .map((u) => u.id);
  if (!segment) return matched;
  const registered = new Set(users.map((u) => u.id));
  const members = [...new Set(segment)].filter((id) => registered.has(id));
  const memberSet = new Set(members);
  const intersection = matched.filter((id) => memberSet.has(id));
  return intersection.length ? intersection : members;
}

@Injectable()
export class AnnouncementAudienceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingInternalClient,
  ) {}

  async resolve(
    rows: Array<{
      id: string;
      targetAudience: string;
      segmentId: string | null;
    }>,
  ) {
    const segmentIds = [
      ...new Set(rows.flatMap((r) => (r.segmentId ? [r.segmentId] : []))),
    ];
    const needsBilling =
      segmentIds.length > 0 || rows.some((r) => r.targetAudience !== 'all');
    const now = new Date();
    const [users, keys, memberships, snapshot] = await Promise.all([
      this.prisma.user.findMany({
        where: { isActive: true, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.apiKey.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          provisioningStatus: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          tenant: { status: 'active', deletedAt: null },
        },
        select: { tenantId: true },
      }),
      this.prisma.tenantMember.findMany({
        where: {
          status: 'active',
          tenant: { status: 'active', deletedAt: null },
        },
        select: { tenantId: true, userId: true },
      }),
      needsBilling
        ? this.billing.request<{
            planUserIds: string[];
            planTenantIds: string[];
            segments: Array<{ id: string; userIds: string[] }>;
          }>('POST', '/announcements/audience', undefined, { segmentIds })
        : Promise.resolve({ planUserIds: [], planTenantIds: [], segments: [] }),
    ]);
    if (
      !snapshot ||
      !Array.isArray(snapshot.planUserIds) ||
      !Array.isArray(snapshot.planTenantIds) ||
      !Array.isArray(snapshot.segments) ||
      segmentIds.some(
        (id) =>
          !snapshot.segments.some(
            (s) => s.id === id && Array.isArray(s.userIds),
          ),
      )
    )
      throw new BadGatewayException('公告受众快照不完整');
    const plans = new Set(snapshot.planUserIds);
    const planTenants = new Set(snapshot.planTenantIds);
    const apiTenants = new Set(keys.map((k) => k.tenantId));
    const apiUsers = new Set<string>();
    for (const member of memberships) {
      if (planTenants.has(member.tenantId)) plans.add(member.userId);
      if (apiTenants.has(member.tenantId)) apiUsers.add(member.userId);
    }
    const identities = users.map((u) => ({
      id: u.id,
      identity: plans.has(u.id) ? 'plan' : apiUsers.has(u.id) ? 'api' : 'free',
    }));
    const segments = new Map(snapshot.segments.map((s) => [s.id, s.userIds]));
    return new Map(
      rows.map((r) => [
        r.id,
        selectRecipients(
          r.targetAudience,
          identities,
          r.segmentId ? segments.get(r.segmentId) : undefined,
        ),
      ]),
    );
  }
}
