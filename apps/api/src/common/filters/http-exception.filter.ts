import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  Logger,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { ErrorCode, EnterpriseAdminError as E } from '@ruidong/shared';
import { EnterpriseAdminAuditService, AuditRequest } from '../../enterprise-admin/enterprise-admin-audit.service';

const HTTP_TO_ERROR_CODE: Record<number, ErrorCode> = {
  400: ErrorCode.VALIDATION_ERROR,
  401: ErrorCode.AUTH_UNAUTHORIZED,
  403: ErrorCode.AUTH_FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  429: ErrorCode.RATE_LIMIT_EXCEEDED,
};

function fastifyRateLimitError(exception: unknown): {
  message: string;
  retryAfter?: string | number;
} | null {
  if (!exception || typeof exception !== 'object') return null;
  const record = exception as Record<string, unknown>;
  if (record.statusCode !== 429) return null;
  const message = typeof record.message === 'string'
    ? record.message
    : '请求过于频繁，请稍后再试';
  const retryAfter = typeof record.retryAfter === 'string' || typeof record.retryAfter === 'number'
    ? record.retryAfter
    : undefined;
  return { message, retryAfter };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);
  constructor(private readonly audit?: EnterpriseAdminAuditService) {}

  async catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    // ArgumentsHost adapters used outside Fastify may only expose a response.
    // Treat a missing request as a non-enterprise route instead of throwing while
    // handling the original exception. The production Fastify adapter always supplies it.
    const request = typeof ctx.getRequest === 'function'
      ? ctx.getRequest<AuditRequest & { url?: string }>()
      : undefined;
    const enterprise = (request?.url ?? '').split('?')[0].startsWith('/api/internal/user/admin/enterprise-admin-creations');
    if (enterprise && request) {
      const tooLarge = (exception as { code?: string })?.code === 'FST_ERR_CTP_BODY_TOO_LARGE'
        || (exception instanceof HttpException && exception.getStatus() === 413);
      let status = tooLarge ? 413 : exception instanceof HttpException ? exception.getStatus() : 503;
      let code: string = tooLarge ? E.UPLOAD_INVALID : this.audit?.errorCode(exception) ?? E.STATE_CONFLICT;
      let message = tooLarge ? '上传内容超过大小上限' : exception instanceof HttpException ? exception.message : '操作暂不可用，未完成';
      // Only trusted/sanitized error codes enter audit; raw Prisma/storage errors may contain object keys.
      if (this.audit) {
        const actor = this.audit.context(request);
        try { if (!actor.reported) await this.audit.rejected(actor, 'HTTP_REJECTED', code); }
        catch { status = 503; code = E.AUDIT_UNAVAILABLE; message = '操作未受理，审计暂不可用'; }
      } else if (exception instanceof HttpException) {
        const response = exception.getResponse() as { code?: string };
        if (typeof response?.code === 'string') code = response.code;
      }
      if (request?.enterpriseAudit) reply.header('X-Request-Id', request.enterpriseAudit.correlationId);
      reply.code(status).send({ code, message, data: null }); return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();

      // 支持自定义 code：throw new HttpException({ code: 'BILLING_...', message }, 4xx)
      let code: string = HTTP_TO_ERROR_CODE[status] ?? ErrorCode.INTERNAL_ERROR;
      let message: string = exception.message;

      if (typeof response === 'object' && response !== null) {
        const res = response as Record<string, unknown>;
        if (typeof res.code === 'string') code = res.code;
        if (typeof res.message === 'string') message = res.message;

        // 429 限流：设置 Retry-After header
        if (status === 429 && typeof res.retryAfter === 'number') {
          reply.header('Retry-After', String(res.retryAfter));
        }
      }

      reply.code(status).send({ code, message, data: null });
      return;
    }

    // Fastify rate-limit runs before Nest creates controller arguments. Its
    // error is a plain object rather than an HttpException, so preserve the
    // intended 429 instead of turning it into an opaque 500.
    const rateLimitError = fastifyRateLimitError(exception);
    if (rateLimitError) {
      if (rateLimitError.retryAfter !== undefined) {
        reply.header('Retry-After', String(rateLimitError.retryAfter));
      }
      reply.code(429).send({
        statusCode: 429,
        code: ErrorCode.RATE_LIMIT_EXCEEDED,
        message: rateLimitError.message,
        data: null,
        ...(rateLimitError.retryAfter !== undefined
          ? { retryAfter: rateLimitError.retryAfter }
          : {}),
      });
      return;
    }

    // 未知异常
    this.logger.error('Unhandled exception', exception instanceof Error ? exception.stack : exception);
    reply.code(500).send({
      code: ErrorCode.INTERNAL_ERROR,
      message: '服务器内部错误',
      data: null,
    });
  }
}
