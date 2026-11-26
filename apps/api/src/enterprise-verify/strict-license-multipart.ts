import { FastifyRequest } from 'fastify';
import { ConfigService } from '@nestjs/config';
import { EnterpriseAdminError as E } from '@ruidong/shared';
import { subjectFailure } from '../enterprise-subject/enterprise-owner-eligibility.service';
import { enterpriseFileMaxBytes } from './enterprise-file-policy';

interface MultipartRegistrar {
  addHook(name: 'onRoute', hook: (route: { url: string; bodyLimit?: number }) => void): void;
  addContentTypeParser(type: string, options: { parseAs: 'buffer'; bodyLimit: number },
    parser: (request: unknown, body: Buffer, done: (error: Error | null, parsed?: Buffer) => void) => void): void;
}
export function registerEnterpriseMultipart(fastify: MultipartRegistrar, config: ConfigService) {
  const limit = enterpriseFileMaxBytes(config) + 1024 * 1024;
  fastify.addHook('onRoute', route => {
    if (/\/(?:internal\/user\/admin\/enterprise-admin-creations\/upload-sessions\/[^/]+\/license|verification\/enterprise\/(?:license|payment-proof))$/.test(route.url)) route.bodyLimit = limit;
  });
  fastify.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: limit },
    (_req, body, done) => done(null, body));
}
export function parseStrictLicenseMultipart(request: FastifyRequest) {
  const contentType = String(request.headers['content-type'] ?? '');
  const match = contentType.match(/^multipart\/form-data\s*;\s*boundary=(?:"([^"\r\n]+)"|([^;\s]+))\s*$/i);
  const boundary = match?.[1] ?? match?.[2];
  const raw = request.body;
  const fail = (): never => subjectFailure(E.UPLOAD_INVALID, '需要且仅允许一个名为 file 的文件字段', 400);
  if (!boundary || boundary.length > 70 || !Buffer.isBuffer(raw)) return fail();
  const start = Buffer.from(`--${boundary}\r\n`), end = Buffer.from(`\r\n--${boundary}--`);
  if (!raw.subarray(0, start.length).equals(start)) return fail();
  const headerEnd = raw.indexOf(Buffer.from('\r\n\r\n'), start.length);
  if (headerEnd < 0 || headerEnd - start.length > 8192) return fail();
  const headers = raw.subarray(start.length, headerEnd).toString('utf8');
  const disposition = headers.match(/^content-disposition:\s*form-data;\s*name="file";\s*filename="([^"\r\n]+)"\s*$/im);
  const mime = headers.match(/^content-type:\s*([^\r\n]+)$/im)?.[1].trim();
  const endAt = raw.lastIndexOf(end);
  if (!disposition || endAt < headerEnd + 4 || raw.subarray(headerEnd + 4, endAt).includes(Buffer.from(`\r\n--${boundary}\r\n`))) return fail();
  const tail = raw.subarray(endAt + end.length).toString('ascii');
  if (tail !== '' && tail !== '\r\n') return fail();
  return { filename: disposition[1], contentType: mime, body: raw.subarray(headerEnd + 4, endAt) };
}
