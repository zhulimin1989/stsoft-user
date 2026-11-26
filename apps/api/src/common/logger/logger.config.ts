import type { Params } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { isProductionEnv } from '../runtime/is-production';

export function enterpriseAdminTelemetryPath(url: string): string {
  const prefix = '/api/internal/user/admin/enterprise-admin-creations';
  const pathname = new URL(url, 'http://user.internal').pathname;
  const suffix = pathname.slice(pathname.indexOf(prefix) + prefix.length);
  if (['', '/', '/capabilities', '/owner-lookup', '/check', '/upload-sessions', '/resolve', '/recovery-inspection'].includes(suffix)) return prefix + suffix;
  if (/^\/upload-sessions\/[^/]+\/license$/.test(suffix)) return `${prefix}/upload-sessions/:sessionId/license`;
  if (/^\/upload-sessions\/[^/]+\/license\/[^/]+\/file$/.test(suffix)) return `${prefix}/upload-sessions/:sessionId/license/:uploadId/file`;
  if (/^\/[^/]+$/.test(suffix)) return `${prefix}/:requestId`;
  if (/^\/[^/]+\/license-file$/.test(suffix)) return `${prefix}/:requestId/license-file`;
  if (/^\/[^/]+\/(retry|recover|recovery)$/.test(suffix)) return `${prefix}/:requestId/${suffix.split('/')[2]}`;
  return `${prefix}/unknown`;
}

export function createLoggerConfig(): Params {
  const isProduction = isProductionEnv();

  return {
    pinoHttp: {
      genReqId: (req) => {
        if (req.url?.startsWith('/api/internal/user/admin/enterprise-admin-creations')) {
          const supplied = req.headers['x-request-id'];
          return typeof supplied === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(supplied) ? supplied : randomUUID();
        }
        return (req.headers['x-request-id'] as string) || randomUUID();
      },
      autoLogging: true,
      serializers: {
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: req.url?.startsWith('/api/internal/user/admin/enterprise-admin-creations') ? enterpriseAdminTelemetryPath(req.url) : req.url,
          };
        },
        res(res) {
          return { statusCode: res.statusCode };
        },
      },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-internal-token"]', 'req.headers["x-admin-context"]',
          'req.headers["x-admin-context-signature"]', 'req.body.phone', 'req.body.ownerPhone', 'req.body.enterpriseVerificationProof',
          'req.body.password', 'req.body.oldPassword', 'req.body.newPassword'],
        censor: '[REDACTED]',
      },
      level: isProduction ? 'info' : 'debug',
      transport: isProduction
        ? undefined
        : { target: 'pino-pretty', options: { colorize: true, singleLine: true } },
    },
  };
}
