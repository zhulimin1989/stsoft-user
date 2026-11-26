import { BadRequestException, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';

export function enterpriseFileMaxBytes(config: ConfigService): number {
  const raw = Number(config.get('ENTERPRISE_VERIFY_MAX_FILE_BYTES'));
  return Number.isFinite(raw) && raw >= 1 ? Math.trunc(raw) : 10 * 1024 * 1024;
}
export function enterpriseUploadTtl(config: ConfigService): number {
  const raw = Number(config.get('ENTERPRISE_ADMIN_UPLOAD_TTL_SECONDS'));
  return Number.isInteger(raw) && raw >= 300 && raw <= 7 * 86400 ? raw : 86400;
}
export function safeEnterpriseFilename(name: string): string {
  return (name || 'license').replace(/[^\w.\-一-龥]/g, '_').slice(0, 128);
}
export function validateEnterpriseFile(input: { filename: string; body: Buffer; contentType?: string }, max: number, strictMime = false, subject = '营业执照') {
  const fail = (code: string, message: string, status: number): never => {
    const body = { code, message, data: null };
    if (status === 413) throw new PayloadTooLargeException(body);
    if (status === 415) throw new UnsupportedMediaTypeException(body);
    throw new BadRequestException(body);
  };
  if (!input.body?.length) fail('license_required', `请上传${subject}`, 400);
  if (input.body.length > max) fail('license_too_large', `${subject}文件超过大小上限`, 413);
  const dot = input.filename.lastIndexOf('.');
  const ext = dot >= 0 ? input.filename.slice(dot + 1).toLowerCase() : '';
  const mime: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' };
  const sniffed = input.body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
    : input.body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
      : input.body.subarray(0, 5).equals(Buffer.from('%PDF-')) ? 'application/pdf' : null;
  if (!mime[ext] || !sniffed) fail('license_invalid_type', '仅支持真实 jpg/jpeg/png/pdf', 415);
  if (mime[ext] !== sniffed || (strictMime && input.contentType?.trim().toLowerCase() !== sniffed)) fail('license_mime_mismatch', '文件类型、声明与扩展名不符', 415);
  return { contentType: sniffed!, ext: ext === 'jpeg' ? 'jpg' : ext, sha256: createHash('sha256').update(input.body).digest('hex'),
    size: input.body.length, originalFilename: safeEnterpriseFilename(input.filename) };
}
