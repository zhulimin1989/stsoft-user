import { Prisma, EnterpriseAdminCreationRequest } from '@prisma/client';
import type { EnterpriseSubjectKeyService } from '../verification/enterprise-subject-key.service';
import { createHash } from 'crypto';
import { normalizeMainlandPhone } from '@ruidong/shared';
export const ADMIN_PROVISION_STEP = 'enterprise_account_provision';
export async function readAdminView(tx: Prisma.TransactionClient, request: EnterpriseAdminCreationRequest, keys: EnterpriseSubjectKeyService) {
  const [ver, app, prov, job] = await Promise.all([
    tx.userVerification.findUnique({ where: { id: request.verificationId } }),
    tx.enterpriseOnboardingApplication.findUnique({ where: { id: request.applicationId } }),
    tx.enterpriseAccountProvisioning.findUnique({ where: { verificationId: request.verificationId } }),
    tx.onboardingProvisioningOutbox.findUnique({ where: { idempotencyKey: `ent-prov:${request.verificationId}` } }),
  ]);
  const ownerId = ver?.userId ?? request.ownerUserId;
  const [user, identity, tenant, member] = await Promise.all([
    tx.user.findUnique({ where: { id: ownerId } }), tx.userIdentityState.findUnique({ where: { userId: ownerId } }),
    prov?.tenantId ? tx.tenant.findUnique({ where: { id: prov.tenantId } }) : null,
    prov?.tenantId ? tx.tenantMember.findUnique({ where: { tenantId_userId: { tenantId: prov.tenantId, userId: ownerId } } }) : null,
  ]);
  const canonical = keys.normalize(ver?.uscc);
  const claim = canonical ? await tx.enterpriseSubjectClaim.findUnique({ where: { usccKey: keys.key(canonical) } }) : null;
  return { request, ver, app, prov, job, user, identity, tenant, member, claim };
}
export type AdminView = Awaited<ReturnType<typeof readAdminView>>;
export function adminAdmitted(v: AdminView) {
  return Boolean(v.ver?.type === 'ENTERPRISE' && v.ver.status === 'VERIFIED' && !v.ver.releasedAt
    && v.user?.isActive && !v.user.deletedAt && v.app?.verificationId === v.ver.id && v.app.userId === v.ver.userId
    && v.app.reviewStatus === 'APPROVED' && v.app.creationSource === 'ADMIN_ASSISTED' && v.app.paymentMode === 'ADMIN_WAIVED'
    && v.app.verifyOutcome === 'admin_offline' && v.app.paymentAmount === null && v.app.paymentProofFileId === null && v.app.paymentSubmittedAt === null
    && v.claim?.verificationId === v.ver.id && v.claim.userId === v.ver.userId && !v.claim.releasedAt && v.prov?.userId === v.ver.userId);
}
export function adminCompleteLocal(v: AdminView, accountId = v.prov?.billingAccountId, activating = false) {
  return Boolean(adminAdmitted(v) && accountId && v.tenant?.id === v.prov?.tenantId && v.tenant?.type === 'enterprise'
    && v.tenant.status === 'active' && !v.tenant.deletedAt && v.tenant.slug === `enterprise-${v.request.verificationId}`
    && v.tenant.ownerUserId === v.ver?.userId && (v.tenant.billingAccountId === accountId || (activating && v.tenant.billingAccountId === null))
    && v.member?.role === 'owner' && v.member.status === 'active'
    && (activating || (v.identity?.currentType === 'ENTERPRISE' && v.identity.currentVerificationId === v.ver?.id)));
}
export function adminSealed(v: AdminView) {
  const proof = v.prov?.completionProof as Record<string, unknown> | null;
  return Boolean(v.prov?.completionVerifiedAt && proof?.version === 1 && proof.verificationId === v.request.verificationId
    && proof.accountId === v.prov.billingAccountId && proof.tenantId === v.prov.tenantId);
}
export function adminPayload(v: AdminView) {
  return { userId: v.request.ownerUserId, verificationId: v.request.verificationId, enterpriseName: v.ver?.enterpriseName ?? '',
    uscc: v.ver?.uscc ?? '', verifiedAt: v.ver?.verifiedAt?.toISOString() ?? '' };
}
export function adminJobValid(v: AdminView) {
  const j = v.job, p = j?.payload as Record<string, unknown> | null;
  return Boolean(j && j.source === 'enterprise_admin' && j.step === ADMIN_PROVISION_STEP && j.userId === v.request.ownerUserId
    && j.idempotencyKey === `ent-prov:${v.request.verificationId}` && p && Object.entries(adminPayload(v)).every(([k, val]) => p[k] === val)
    && Number.isInteger(j.attempts) && j.attempts >= 0 && Number.isInteger(j.maxAttempts) && j.maxAttempts > 0);
}
export function adminFingerprintValid(v: AdminView) {
  const r = v.request, phone = normalizeMainlandPhone(v.user?.phone);
  return Boolean(phone && r.fingerprintVersion === 1 && r.fingerprint === createHash('sha256').update(JSON.stringify([
    'v1', v.ver?.enterpriseName, v.ver?.uscc, r.ownerUserId, phone, r.uploadSessionId, r.licenseUploadId,
  ])).digest('hex'));
}
