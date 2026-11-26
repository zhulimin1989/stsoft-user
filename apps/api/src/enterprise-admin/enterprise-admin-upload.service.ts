import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStoreFactory } from '../enterprise-verify/object-store/object-store.factory';
import { enterpriseFileMaxBytes, enterpriseUploadTtl, validateEnterpriseFile } from '../enterprise-verify/enterprise-file-policy';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { EnterpriseAdminAuditService, EnterpriseAuditContext } from './enterprise-admin-audit.service';

@Injectable()
export class EnterpriseAdminUploadService {
  constructor(private readonly prisma: PrismaService, private readonly config: ConfigService,
    private readonly stores: ObjectStoreFactory, private readonly audit: EnterpriseAdminAuditService) {}
  interval(key: string, fallback: number): number {
    const value = Number(this.config.get(key));
    return Number.isInteger(value) && value >= 1000 && value <= 86400000 ? value : fallback;
  }
  async now(tx: Prisma.TransactionClient): Promise<Date> {
    return (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0].now;
  }
  private actor(ctx: EnterpriseAuditContext): string {
    if (ctx.operatorType !== 'ADMIN' || !ctx.operatorId) subjectFailure(E.STATE_CONFLICT, '缺少可信运营身份');
    return ctx.operatorId;
  }
  private privateKey(upload: { id: string; sessionId: string; contentType: string; objectKey: string }): boolean {
    const prefix = (this.config.get<string>('ENTERPRISE_VERIFY_STORAGE_PREFIX')?.trim() || 'enterprise-verifications').replace(/\/+$/, '');
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' } as Record<string, string>)[upload.contentType];
    return Boolean(ext) && upload.objectKey === `${prefix}/admin-pending/${upload.sessionId}/${upload.id}/license.${ext}`;
  }
  async lockFile(tx: Prisma.TransactionClient, sessionId: string, uploadId?: string) {
    await tx.$queryRaw`SELECT id FROM enterprise_admin_upload_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (uploadId) await tx.$queryRaw`SELECT id FROM enterprise_admin_license_uploads WHERE id = ${uploadId} FOR UPDATE`;
    const session = await tx.enterpriseAdminUploadSession.findUnique({ where: { id: sessionId } });
    const upload = uploadId ? await tx.enterpriseAdminLicenseUpload.findUnique({ where: { id: uploadId }, include: { request: { select: { id: true } } } }) : null;
    if (upload && upload.sessionId !== sessionId) subjectFailure(E.UPLOAD_INVALID, '文件引用无效');
    return { session, upload };
  }
  private owned(session: { uploaderAdminId: string } | null, ctx: EnterpriseAuditContext) {
    if (!session || session.uploaderAdminId !== this.actor(ctx)) subjectFailure(E.UPLOAD_INVALID, '上传会话无效或不属于当前运营');
  }
  async createSession(ctx: EnterpriseAuditContext) {
    return this.prisma.$transaction(async tx => {
      const now = await this.now(tx);
      const session = await tx.enterpriseAdminUploadSession.create({ data: { uploaderAdminId: this.actor(ctx), createdAt: now,
        expiresAt: new Date(now.getTime() + enterpriseUploadTtl(this.config) * 1000) } });
      await this.audit.appendWithTx(tx, ctx, 'UPLOAD_SESSION_CREATED', session.id, { sessionId: session.id });
      return { id: session.id, expiresAt: session.expiresAt.toISOString() };
    });
  }
  async upload(ctx: EnterpriseAuditContext, sessionId: string, input: { filename: string; contentType?: string; body: Buffer }) {
    let metadata: ReturnType<typeof validateEnterpriseFile>;
    try { metadata = validateEnterpriseFile(input, enterpriseFileMaxBytes(this.config), true); }
    catch (error) { subjectFailure(E.UPLOAD_INVALID, '执照类型、声明或大小不符合要求', error instanceof HttpException ? error.getStatus() : 400); }
    const id = randomUUID(), owner = randomUUID(), lease = this.interval('ENTERPRISE_ADMIN_UPLOAD_LEASE_MS', 120000);
    const prefix = (this.config.get<string>('ENTERPRISE_VERIFY_STORAGE_PREFIX')?.trim() || 'enterprise-verifications').replace(/\/+$/, '');
    const objectKey = `${prefix}/admin-pending/${sessionId}/${id}/license.${metadata.ext}`;
    const expiresAt = await this.prisma.$transaction(async tx => {
      const { session } = await this.lockFile(tx, sessionId); this.owned(session, ctx);
      const now = await this.now(tx);
      if (session!.expiresAt <= now) subjectFailure(E.UPLOAD_EXPIRED, '上传会话已过期');
      await tx.enterpriseAdminLicenseUpload.create({ data: { id, sessionId, objectKey, contentType: metadata.contentType,
        sha256: metadata.sha256, size: metadata.size, originalFilename: metadata.originalFilename,
        writeOwner: owner, writeLeaseUntil: new Date(now.getTime() + lease) } });
      await this.audit.appendWithTx(tx, ctx, 'UPLOAD_RESERVED', id, { sessionId, uploadId: id, size: metadata.size, contentType: metadata.contentType });
      return session!.expiresAt;
    });
    let heartbeatBusy = false;
    const heartbeat = setInterval(() => {
      if (heartbeatBusy) return; heartbeatBusy = true;
      void this.prisma.$executeRaw`UPDATE enterprise_admin_license_uploads SET write_lease_until = clock_timestamp() + ${lease} * interval '1 millisecond'
        WHERE id = ${id} AND status = 'UPLOADING' AND write_owner = ${owner} AND write_lease_until > clock_timestamp()`
        .catch(() => {}).finally(() => { heartbeatBusy = false; });
    }, Math.max(250, Math.floor(lease / 3)));
    heartbeat.unref();
    try {
      await this.stores.create().putObject({ key: objectKey, body: input.body, contentType: metadata.contentType });
      await this.prisma.$transaction(async tx => {
        const { session, upload } = await this.lockFile(tx, sessionId, id);
        const now = await this.now(tx);
        if (!upload || upload.status !== 'UPLOADING' || upload.writeOwner !== owner || !upload.writeLeaseUntil || upload.writeLeaseUntil <= now
          || !session || session.expiresAt <= now || upload.request) subjectFailure(E.UPLOAD_EXPIRED, '上传已过期或被回收，请重新上传');
        const changed = await tx.enterpriseAdminLicenseUpload.updateMany({ where: { id, status: 'UPLOADING', writeOwner: owner },
          data: { status: 'READY', uploadedAt: now, writeOwner: null, writeLeaseUntil: null } });
        if (changed.count !== 1) subjectFailure(E.STATE_CONFLICT, '上传状态已变化');
        await this.audit.appendWithTx(tx, ctx, 'UPLOAD_READY', id, { sessionId, uploadId: id, size: metadata.size, contentType: metadata.contentType });
      });
      return { id, sessionId, contentType: metadata.contentType, size: metadata.size, sha256: metadata.sha256, expiresAt: expiresAt.toISOString() };
    } catch (error) {
      // A late put may finish after a cleaner deleted an expired object. Requeue
      // its durable tombstone; never resurrect READY, never touch consumed files.
      try { await this.abandon(id, sessionId); await this.cleanupOne(id); } catch { /* metadata/tombstone remains recoverable */ }
      if (error instanceof HttpException) throw error;
      subjectFailure(E.UPLOAD_UNAVAILABLE, '执照存储暂不可用，请重新上传', 503);
    } finally { clearInterval(heartbeat); }
  }
  async abandon(id: string, sessionId: string) {
    await this.prisma.$transaction(async tx => {
      const { upload } = await this.lockFile(tx, sessionId, id);
      if (!upload || upload.status === 'CONSUMED' || upload.request) return;
      await tx.enterpriseAdminLicenseUpload.update({ where: { id }, data: { status: 'CLEANUP_PENDING', writeOwner: null,
        writeLeaseUntil: null, cleanupDueAt: await this.now(tx) } });
    });
  }
  async read(ctx: EnterpriseAuditContext, sessionId: string, uploadId: string) {
    const { session, upload } = await this.prisma.$transaction(async tx => {
      const value = await this.lockFile(tx, sessionId, uploadId); this.owned(value.session, ctx);
      if (!value.upload || !this.privateKey(value.upload) || !['READY', 'CONSUMED'].includes(value.upload.status)) subjectFailure(E.UPLOAD_INVALID, '执照不可读取');
      if (value.upload.status !== 'CONSUMED' && value.session!.expiresAt <= await this.now(tx)) subjectFailure(E.UPLOAD_EXPIRED, '上传会话已过期');
      return value;
    });
    try {
      const body = await this.stores.create().readObject(upload!.objectKey);
      // Integrity check also prevents serving a replaced/truncated object as a license.
      const checked = validateEnterpriseFile({ filename: upload!.originalFilename, contentType: upload!.contentType, body }, upload!.size, true);
      if (checked.sha256 !== upload!.sha256 || body.length !== upload!.size) throw new Error('integrity');
      return { body, contentType: upload!.contentType, filename: upload!.originalFilename };
    } catch { subjectFailure(E.UPLOAD_UNAVAILABLE, '执照对象暂不可读取', 503); }
  }
  async consumeWithTx(tx: Prisma.TransactionClient, ctx: EnterpriseAuditContext, requestId: string) {
    const request = await tx.enterpriseAdminCreationRequest.findUnique({ where: { id: requestId } });
    if (!request || request.createdByAdminId !== this.actor(ctx)) subjectFailure(E.UPLOAD_INVALID, '受理文件关联无效');
    const { session, upload } = await this.lockFile(tx, request.uploadSessionId, request.licenseUploadId); this.owned(session, ctx);
    const now = await this.now(tx);
    if (session!.expiresAt <= now) subjectFailure(E.UPLOAD_EXPIRED, '上传会话已过期');
    if (!upload || upload.status !== 'READY' || upload.consumedAt || upload.cleanupOwner) subjectFailure(E.UPLOAD_USED, '执照已消费或被清理');
    if (!this.privateKey(upload)) subjectFailure(E.UPLOAD_INVALID, '执照对象归属不一致');
    if (upload.request?.id !== requestId) subjectFailure(E.UPLOAD_INVALID, '执照受理关联不一致');
    const verification = await tx.userVerification.findUnique({ where: { id: request.verificationId } });
    if (!verification || verification.userId !== request.ownerUserId || verification.type !== 'ENTERPRISE' || verification.releasedAt) subjectFailure(E.STATE_CONFLICT, '执照认证关联不一致');
    const changed = await tx.enterpriseAdminLicenseUpload.updateMany({ where: { id: upload.id, status: 'READY', consumedAt: null },
      data: { status: 'CONSUMED', consumedAt: now, writeOwner: null, writeLeaseUntil: null, cleanupOwner: null, cleanupLeaseUntil: null, cleanupDueAt: null } });
    if (changed.count !== 1) subjectFailure(E.UPLOAD_USED, '执照消费发生冲突');
    const file = await tx.enterpriseVerificationFile.create({ data: { id: upload.id, userId: request.ownerUserId, verificationId: request.verificationId,
      kind: 'license', objectKey: upload.objectKey, sha256: upload.sha256, contentType: upload.contentType, size: upload.size,
      originalFilename: upload.originalFilename, uploadedAt: upload.uploadedAt! } });
    await tx.userVerification.update({ where: { id: verification.id }, data: { licenseFileId: file.id, licenseObjectKey: file.objectKey,
      licenseFileHash: file.sha256, licenseUploadedAt: file.uploadedAt } });
    await this.audit.appendWithTx(tx, ctx, 'UPLOAD_CONSUMED', requestId, { sessionId: session!.id, uploadId: upload.id,
      licenseFileId: file.id, verificationId: verification.id, ownerUserId: request.ownerUserId }, requestId);
    return file;
  }
  async cleanupOne(id: string): Promise<boolean> {
    const candidate = await this.prisma.enterpriseAdminLicenseUpload.findUnique({ where: { id } });
    if (!candidate) return false;
    const owner = randomUUID(), ctx: EnterpriseAuditContext = { attemptId: owner, correlationId: owner, operatorType: 'SYSTEM', operatorId: null };
    const claimed = await this.prisma.$transaction(async tx => {
      const { session, upload } = await this.lockFile(tx, candidate.sessionId, id);
      const now = await this.now(tx);
      if (!session || !upload || upload.status === 'CONSUMED' || upload.consumedAt || upload.request) return null;
      if (!this.privateKey(upload) || await tx.enterpriseVerificationFile.findFirst({ where: { objectKey: upload.objectKey }, select: { id: true } })) return null;
      if (upload.cleanupLeaseUntil && upload.cleanupLeaseUntil > now) return null;
      if (upload.cleanupDueAt && upload.cleanupDueAt > now) return null;
      if (['READY', 'UPLOADING'].includes(upload.status) && session.expiresAt > now) return null;
      if (upload.status === 'UPLOADING' && upload.writeLeaseUntil && upload.writeLeaseUntil > now) return null;
      await tx.enterpriseAdminLicenseUpload.update({ where: { id }, data: { status: 'CLEANUP_PENDING', cleanupOwner: owner,
        cleanupLeaseUntil: new Date(now.getTime() + this.interval('ENTERPRISE_ADMIN_CLEANUP_LEASE_MS', 120000)),
        cleanupAttempts: { increment: 1 } } });
      await this.audit.appendWithTx(tx, ctx, 'CLEANUP_CLAIMED', owner, { sessionId: session.id, uploadId: id });
      return upload;
    });
    if (!claimed) return false;
    let failed = false;
    try { await this.stores.create().deleteObject(claimed.objectKey); } catch { failed = true; }
    await this.prisma.$transaction(async tx => {
      await this.lockFile(tx, candidate.sessionId, id); const now = await this.now(tx);
      const changed = await tx.enterpriseAdminLicenseUpload.updateMany({ where: { id, status: 'CLEANUP_PENDING', consumedAt: null, cleanupOwner: owner },
        data: { status: failed ? 'CLEANUP_PENDING' : 'DELETED', cleanupOwner: null, cleanupLeaseUntil: null,
          writeOwner: null, writeLeaseUntil: null, cleanupError: failed ? 'OBJECT_DELETE_FAILED' : null,
          cleanupDueAt: new Date(now.getTime() + this.interval(failed ? 'ENTERPRISE_ADMIN_CLEANUP_RETRY_MS' : 'ENTERPRISE_ADMIN_CLEANUP_RECHECK_MS', failed ? 30000 : 3600000)) } });
      if (changed.count) await this.audit.appendWithTx(tx, ctx, failed ? 'CLEANUP_FAILED' : 'CLEANUP_DELETED', owner,
        { sessionId: candidate.sessionId, uploadId: id }, null, failed ? E.UPLOAD_UNAVAILABLE : null);
    });
    return true;
  }
  async cleanupBatch(limit = 50) {
    const now = await this.now(this.prisma);
    const candidates = await this.prisma.enterpriseAdminLicenseUpload.findMany({ where: { consumedAt: null, request: { is: null },
      AND: [{ OR: [{ cleanupLeaseUntil: null }, { cleanupLeaseUntil: { lte: now } }] },
        { OR: [{ status: { not: 'UPLOADING' } }, { writeLeaseUntil: null }, { writeLeaseUntil: { lte: now } }] }],
      OR: [{ status: { in: ['CLEANUP_PENDING', 'DELETED'] }, OR: [{ cleanupDueAt: null }, { cleanupDueAt: { lte: now } }] },
        { status: { in: ['UPLOADING', 'READY'] }, session: { expiresAt: { lte: now } } }] },
      orderBy: [{ cleanupDueAt: { sort: 'asc', nulls: 'first' } }, { updatedAt: 'asc' }], take: Number.isInteger(limit) ? Math.min(100, Math.max(1, limit)) : 50 });
    let cleaned = 0;
    for (const candidate of candidates) if (await this.cleanupOne(candidate.id)) cleaned++;
    return cleaned;
  }
}
