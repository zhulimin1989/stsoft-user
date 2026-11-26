// MUST be first: Sentry's OpenTelemetry hooks only catch modules imported
// after init(). Any reorder here silently blinds error tracking.
import './instrument';

process.env.RUIDONG_SERVICE ||= 'user-api';

import cluster from 'node:cluster';
import os from 'node:os';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import { Logger } from 'nestjs-pino';
import { VersioningType, VERSION_NEUTRAL } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { assertProductionSecrets } from './common/utils/assert-production-secrets';
import { registerSecurityPlugins } from './common/security/security.plugin';
import { registerRuntimePlaneGuard } from './common/security/runtime-plane';
import { resolveCorsOrigins } from './common/security/cors-origins';
import { isCsrfExemptPath } from './common/security/csrf-exempt-paths';
import { RedisService } from './redis/redis.service';
import { ConfigService } from '@nestjs/config';
import { registerEnterpriseMultipart } from './enterprise-verify/strict-license-multipart';
import { shouldCapturePaymentNotifyRawBody } from './payment/payment-notify-paths';

const NUM_WORKERS = Math.min(os.cpus().length, 4);

if (cluster.isPrimary && process.env.NODE_ENV === 'production') {
  let isShuttingDown = false;

  console.log(`Primary ${process.pid}: starting ${NUM_WORKERS} workers`);
  for (let i = 0; i < NUM_WORKERS; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code) => {
    if (isShuttingDown) {
      console.log(`Worker ${worker.process.pid} exited during shutdown`);
      return;
    }
    console.log(`Worker ${worker.process.pid} exited (code=${code}), restarting`);
    cluster.fork();
  });

  // 优雅关闭：收到信号后停止 fork，等待 workers 退出
  const gracefulShutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Primary received ${signal}, shutting down workers...`);
    cluster.disconnect(() => {
      console.log('All workers disconnected, primary exiting');
      process.exit(0);
    });
    // 兜底：10s 后强制退出
    setTimeout(() => {
      console.log('Force exit after timeout');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
} else {
  bootstrap();
}

async function bootstrap() {
  // Fail-fast: production deploys must not start with placeholder secrets
  // from .env.example. In non-prod this is a warning only.
  assertProductionSecrets();

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      trustProxy: true,
      bodyLimit: 4 * 1024 * 1024, // 4MB（LLM 长上下文请求）
      requestTimeout: 300_000,     // 5 分钟（流式请求需要较长时间）
      keepAliveTimeout: 72_000,    // 72s（略大于 ALB 默认 60s）
    }),
    { bufferLogs: true },
  );

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks(); // 优雅关闭：SIGTERM 时清理 Prisma/Redis 连接

  const fastifyInstance = app.getHttpAdapter().getInstance();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await fastifyInstance.register(fastifyCookie as any, {
    secret: process.env.COOKIE_SECRET || process.env.JWT_SECRET,
  });

  // Helmet + global rate-limit. Must be registered before route handlers so
  // security headers apply everywhere and the limiter sees every request.
  // Rate-limit counters live in Redis when available so horizontal scaling
  // shares the budget — single-instance dev falls back to in-memory.
  // Cast: NestJS 11 platform-fastify pins fastify@5.8.2, plugins bring 5.8.4.
  // Runtime shape is identical; only the decorated types differ.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await registerSecurityPlugins(fastifyInstance as any, {
    redis: app.get(RedisService),
  });
  await registerRuntimePlaneGuard(fastifyInstance as any, 'user');
  // Payment notification proxying preserves the original provider payload.
  // Billing verifies provider signatures after forwarding, so capture rawBody
  // before Fastify parses JSON/form data.
  fastifyInstance.addHook('preParsing', async (request: any, _reply: any, payload: any) => {
    if (shouldCapturePaymentNotifyRawBody(request.url)) {
      const chunks: Buffer[] = [];
      for await (const chunk of payload) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const raw = Buffer.concat(chunks);
      request.rawBody = raw;
      // 返回新的可读流给 Fastify 继续解析
      const { Readable } = require('stream');
      return Readable.from(raw);
    }
    return payload;
  });

  // NestJS FastifyAdapter 已内置 application/x-www-form-urlencoded 解析
  // 支付宝回调的 form-urlencoded 格式可直接在 Controller 中通过 @Body() 获取

  // 企业实名营业执照上传（multipart/form-data）：不引入 @fastify/multipart 依赖，
  // 把整段 body 缓冲为 Buffer 挂到 request.body，由 enterprise-verify/multipart.util 做单文件解析。
  //
  // bodyLimit 匹配（选项 a，路由级放开）：全局 bodyLimit=4MB 会在业务层之前以不透明 413 挡下
  // 4–10MB 的营业执照，使 license_too_large 部分不可达。这里**仅对 multipart/form-data**（只有营业执照上传用）
  // 把 bodyLimit 抬到 ENTERPRISE_VERIFY_MAX_FILE_BYTES + multipart 框架开销（boundary/headers），
  // 其余路由保持 4MB 全局限制不变。这样 <= max 的文件进业务层，>max 且 <= parser 上限的文件在业务层返回
  // license_too_large（413 + 业务码），真正超巨包才由 Fastify 兜底 413。
  registerEnterpriseMultipart(fastifyInstance, app.get(ConfigService));

  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: VERSION_NEUTRAL,
    prefix: 'v',
  });
  const corsOrigins = resolveCorsOrigins({
    names: ['USER_CORS_ORIGINS', 'CORS_ORIGINS'],
    devDefaults: ['http://localhost:5173', 'http://localhost:5174', 'http://localhost:3000'],
    label: 'user API',
  });
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });

  // CSRF: Origin 校验 — 拒绝来源不匹配的状态变更请求
  fastifyInstance.addHook('onRequest', async (request, reply) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
      // 豁免: 签名支付回调、受 internal token 保护的服务间接口
      if (isCsrfExemptPath(request.url)) return;
      const origin = request.headers.origin;
      if (!origin || !corsOrigins.includes(origin)) {
        reply.code(403).send({ code: 403, message: 'Forbidden: origin mismatch', data: null });
      }
    }
  });

  // OpenAPI / Swagger（仅开发环境）
  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('ruidong user API')
      .setDescription('用户安全域 API — 认证、用户门户、API Key、用户侧网关')
      .setVersion('1.0.0')
      .addCookieAuth('access_token')
      .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'API Key' })
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');

  // Worker 收到 disconnect 时触发 Nest 优雅关闭（清理 Prisma/Redis）
  if (cluster.isWorker) {
    process.on('disconnect', () => {
      app.close().catch(() => {});
    });
  }
}
