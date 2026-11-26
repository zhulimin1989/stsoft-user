import { ConflictException, Injectable, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient, Prisma } from '@prisma/client';
import { CryptoService } from '../common/security/crypto.service';

/**
 * 应用 email/phone 字段加解密扩展。
 * 自动对 user.email / user.phone 在写入前加密、读取后解密。
 * 缺密钥或解密失败时退化为透传，兼容旧明文数据。
 */
function emailPhoneEncryptionExtension(crypto: CryptoService) {
  return Prisma.defineExtension({
    name: 'email-phone-encryption',
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          // Relation includes do not execute the nested model's query extension.
          // Keep contact/verification reads consistent for mirrors and Owner transfer.
          return decryptRelations(await query(args), crypto);
        },
      },
      user: {
        async create({ args, query }) {
          args.data = _encryptUserData(args.data, crypto);
          const result = await query(args);
          return _decryptUserResult(result, crypto);
        },
        async createMany({ args, query }) {
          if (Array.isArray(args.data)) {
            args.data = args.data.map((d) => _encryptUserData(d, crypto));
          }
          return query(args);
        },
        async update({ args, query }) {
          args.data = _encryptUserData(args.data, crypto);
          const result = await query(args);
          return _decryptUserResult(result, crypto);
        },
        async updateMany({ args, query }) {
          args.data = _encryptUserData(args.data, crypto);
          return query(args);
        },
        async upsert({ args, query }) {
          args.create = _encryptUserData(args.create, crypto);
          args.update = _encryptUserData(args.update, crypto);
          const result = await query(args);
          return _decryptUserResult(result, crypto);
        },
        async findUnique({ args, query }) {
          const result = await readUniqueContact(args, query, crypto, false);
          return result ? _decryptUserResult(result, crypto) : null;
        },
        async findUniqueOrThrow({ args, query }) {
          const result = await readUniqueContact(args, query, crypto, true);
          return _decryptUserResult(result, crypto);
        },
        async findFirst({ args, query }) {
          args.where = _encryptUserWhere(args.where, crypto, true);
          const result = await query(args);
          return result ? _decryptUserResult(result, crypto) : null;
        },
        async findFirstOrThrow({ args, query }) {
          args.where = _encryptUserWhere(args.where, crypto, true);
          const result = await query(args);
          return _decryptUserResult(result, crypto);
        },
        async findMany({ args, query }) {
          args.where = _encryptUserWhere(args.where, crypto, true);
          const results = await query(args);
          return results.map((r: any) => _decryptUserResult(r, crypto));
        },
      },
      // 实名认证：企业名称 / 统一社会信用代码加密
      userVerification: {
        async create({ args, query }) {
          args.data = _encryptVerificationData(args.data, crypto);
          const result = await query(args);
          return _decryptVerificationResult(result, crypto);
        },
        async update({ args, query }) {
          args.data = _encryptVerificationData(args.data, crypto);
          const result = await query(args);
          return _decryptVerificationResult(result, crypto);
        },
        async upsert({ args, query }) {
          args.create = _encryptVerificationData(args.create, crypto);
          args.update = _encryptVerificationData(args.update, crypto);
          const result = await query(args);
          return _decryptVerificationResult(result, crypto);
        },
        async findUnique({ args, query }) {
          const result = await query(args);
          return result ? _decryptVerificationResult(result, crypto) : null;
        },
        async findUniqueOrThrow({ args, query }) {
          const result = await query(args);
          return _decryptVerificationResult(result, crypto);
        },
        async findFirst({ args, query }) {
          const result = await query(args);
          return result ? _decryptVerificationResult(result, crypto) : null;
        },
        async findFirstOrThrow({ args, query }) {
          const result = await query(args);
          return _decryptVerificationResult(result, crypto);
        },
        async findMany({ args, query }) {
          const results = await query(args);
          return results.map((r: any) => _decryptVerificationResult(r, crypto));
        },
      },
    },
  });
}

function _encryptUserData(data: any, crypto: CryptoService): any {
  if (!data || typeof data !== 'object') return data;
  const d = { ...data };
  if (typeof d.email === 'string') d.email = crypto.encrypt(d.email);
  if (typeof d.phone === 'string') d.phone = crypto.encrypt(d.phone);
  return d;
}

async function readUniqueContact(args: any, query: (args: any) => Promise<any>, crypto: CryptoService, required: boolean) {
  const contact = typeof args.where?.email === 'string' || typeof args.where?.phone === 'string';
  const addId = contact && args.select && args.select.id !== true;
  const selected = addId ? { ...args, select: { ...args.select, id: true } } : args;
  const original = { ...selected, where: args.where };
  let missing: unknown;
  const read = async (input: any) => {
    try { return await query(input); }
    catch (error) { if (required && (error as { code?: string }).code === 'P2025') { missing = error; return null; } throw error; }
  };
  const indexed = await read({ ...selected, where: _encryptUserWhere(args.where, crypto) });
  const legacy = contact ? await read(original) : null;
  if (indexed && legacy && indexed.id !== legacy.id) throw new ConflictException('联系方式存在多个历史账号，请人工处理');
  const result = indexed ?? legacy;
  if (!result && required) throw missing;
  if (result && addId) { const { id: _id, ...withoutId } = result; return withoutId; }
  return result;
}

function decryptRelations(value: any, crypto: CryptoService): any {
  if (Array.isArray(value)) return value.map(item => decryptRelations(item, crypto));
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const result = { ...value };
  for (const [key, field] of Object.entries(result)) {
    if (['email', 'phone', 'uscc', 'enterpriseName'].includes(key) && typeof field === 'string') result[key] = crypto.decrypt(field) ?? field;
    else if (field && typeof field === 'object') result[key] = decryptRelations(field, crypto);
  }
  return result;
}

function _encryptUserWhere(where: any, crypto: CryptoService, legacy = false): any {
  if (!where || typeof where !== 'object') return where;
  const w = { ...where };
  if (typeof w.email === 'string') w.email = legacy ? { in: [...new Set([w.email, crypto.encrypt(w.email)])] } : crypto.encrypt(w.email);
  if (typeof w.phone === 'string') w.phone = legacy ? { in: [...new Set([w.phone, crypto.encrypt(w.phone)])] } : crypto.encrypt(w.phone);
  if (Array.isArray(w.OR)) {
    w.OR = w.OR.map((clause: any) => {
      if (!clause || typeof clause !== 'object') return clause;
      const c = { ...clause };
      if (typeof c.email === 'string') c.email = legacy ? { in: [...new Set([c.email, crypto.encrypt(c.email)])] } : crypto.encrypt(c.email);
      if (typeof c.phone === 'string') c.phone = legacy ? { in: [...new Set([c.phone, crypto.encrypt(c.phone)])] } : crypto.encrypt(c.phone);
      return c;
    });
  }
  return w;
}

function _decryptUserResult(user: any, crypto: CryptoService): any {
  if (!user || typeof user !== 'object') return user;
  const u = { ...user };
  if (typeof u.email === 'string') u.email = crypto.decrypt(u.email) ?? u.email;
  if (typeof u.phone === 'string') u.phone = crypto.decrypt(u.phone) ?? u.phone;
  return u;
}

function _encryptVerificationData(data: any, crypto: CryptoService): any {
  if (!data || typeof data !== 'object') return data;
  const d = { ...data };
  if (typeof d.enterpriseName === 'string') d.enterpriseName = crypto.encrypt(d.enterpriseName);
  if (typeof d.uscc === 'string') d.uscc = crypto.encrypt(d.uscc);
  return d;
}

function _decryptVerificationResult(record: any, crypto: CryptoService): any {
  if (!record || typeof record !== 'object') return record;
  const r = { ...record };
  if (typeof r.enterpriseName === 'string') r.enterpriseName = crypto.decrypt(r.enterpriseName) ?? r.enterpriseName;
  if (typeof r.uscc === 'string') r.uscc = crypto.decrypt(r.uscc) ?? r.uscc;
  return r;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(
    @Optional() config?: ConfigService,
    @Optional() crypto?: CryptoService,
  ) {
    super(createPrismaClientOptions(config));

    // 有密钥时：用 $extends 包装，通过 Proxy 把 prisma 操作透明代理到扩展客户端，
    // 同时保留 onModuleInit / onModuleDestroy 等 PrismaService 自身方法。
    if (crypto?.enabled) {
      const extended = (this as unknown as PrismaClient).$extends(
        emailPhoneEncryptionExtension(crypto),
      );
      return new Proxy(this, {
        get(target, prop, receiver) {
          // Only Nest lifecycle hooks belong to the service. Prisma delegates and
          // $transaction also exist on the base client: preferring them bypasses
          // encryption, including every interactive transaction's writes.
          if (prop === 'onModuleInit' || prop === 'onModuleDestroy') {
            const value = Reflect.get(target, prop, receiver);
            // 函数类型的属性（如 onModuleInit）绑定到原始 target
            if (typeof value === 'function') return value.bind(target);
            return value;
          }
          // 其他所有属性（user / $connect / $disconnect / $transaction …）代理到扩展客户端
          const extValue = Reflect.get(extended, prop, extended);
          if (extValue === undefined) return Reflect.get(target, prop, receiver);
          if (typeof extValue === 'function') return extValue.bind(extended);
          return extValue;
        },
        set(target, prop, value, receiver) {
          return Reflect.set(target, prop, value, receiver);
        },
      }) as PrismaService;
    }
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}

export function resolvePrismaDatasourceUrl(
  env: NodeJS.ProcessEnv,
  config?: Pick<ConfigService, 'get'>,
): string | undefined {
  return config?.get<string>('DATABASE_URL') || env.DATABASE_URL;
}

function createPrismaClientOptions(config?: ConfigService): Prisma.PrismaClientOptions | undefined {
  const url = resolvePrismaDatasourceUrl(process.env, config);
  if (!url) return undefined;
  return {
    datasources: {
      db: { url },
    },
  };
}
