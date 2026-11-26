#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const scanRoots = ['apps/api/src'];
const allowList = new Set([
  'apps/api/src/prisma/prisma.service.ts',
  'apps/api/src/common/utils/assert-production-secrets.ts',
]);
const envFiles = ['.env.example', '.env.production.example'];
const forbiddenEnvKeys = new Set([
  'BILLING_DATABASE_URL',
  'BILLING_USAGE_KAFKA_ENABLED',
  'BILLING_USAGE_KAFKA_BROKERS',
  'BILLING_USAGE_KAFKA_TOPICS',
  'BILLING_USAGE_KAFKA_TOPIC',
  'BILLING_USAGE_KAFKA_GROUP_ID',
  'BILLING_USAGE_KAFKA_CLIENT_ID',
  'BILLING_USAGE_KAFKA_CONCURRENCY',
  'BILLING_USAGE_KAFKA_SSL',
  'BILLING_USAGE_KAFKA_USERNAME',
  'BILLING_USAGE_KAFKA_PASSWORD',
  'BILLING_USAGE_KAFKA_SASL_MECHANISM',
  'ADMIN_DATABASE_URL',
  'USER_DATABASE_URL',
  'PUBLISHER_BASE_URL',
  'PUBLISHER_USER_TOKEN',
  'PUBLISHER_BILLING_TOKEN',
  'PUBLISHER_ADMIN_TOKEN',
  'PUBLISHER_SRE_TOKEN',
  'USER_LEGACY_PUBLISHER_SYNC_ENABLED',
  'CHANNEL_SECRET_ENCRYPTION_MODE',
  'CHANNEL_KMS_KEY_ID',
  'CHANNEL_KMS_REGION',
  'CHANNEL_KMS_ENDPOINT',
  'KMS_HMAC_SECRET',
  'GATEWAY_KMS_HMAC_SECRET',
  'WECHAT_APP_ID',
  'WECHAT_MCH_ID',
  'WECHAT_API_V3_KEY',
  'WECHAT_SERIAL_NO',
  'WECHAT_PRIVATE_KEY_PATH',
  'WECHAT_NOTIFY_URL',
  'ALIPAY_APP_ID',
  'ALIPAY_PRIVATE_KEY',
  'ALIPAY_ALIPAY_PUBLIC_KEY',
  'ALIPAY_NOTIFY_URL',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_SUCCESS_URL',
  'STRIPE_CANCEL_URL',
]);

const forbiddenPackageDependencies = new Set([
  '@aws-sdk/client-kms',
  'alipay-sdk',
  'kafkajs',
  'stripe',
  'wechatpay-node-v3',
]);

const forbiddenPrismaModels = [
  'Product',
  'Plan',
  'Order',
  'PaymentProviderInstance',
  'CreditTransaction',
  'BalanceTransaction',
  'UserWallet',
  'TenantWallet',
  'BalanceGrant',
  'BalanceConsumptionAllocation',
  'TokenUsage',
  'Channel',
  'AuditLog',
  'AdminRole',
  'AdminMember',
  'AdminActivityLog',
  'GatewayBillingEvent',
  'PublisherSyncJob',
  'Campaign',
  'DiscountCode',
  'StripeEvent',
  'RiskRule',
  'RiskList',
  'RiskFlag',
  'AlertEvent',
  'CreditPolicy',
  'ReferralProgram',
  'ReferralCode',
  'ReferralRedemption',
  'TenantProductEntitlement',
  'CodingPlanEntitlement',
];

const ignoredSegments = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.turbo',
]);

const patterns = [
  {
    name: 'manual PrismaClient construction',
    regex: /\bnew\s+PrismaClient\s*\(/,
  },
  {
    name: 'manual Prisma datasource override',
    regex: /\bdatasources\s*:\s*\{/,
  },
  {
    name: 'direct split database URL access',
    regex: /\b(BILLING_DATABASE_URL|ADMIN_DATABASE_URL|USER_DATABASE_URL)\b/,
  },
];

const runtimeBoundaryChecks = [
  {
    file: 'apps/api/src/app.module.ts',
    required: [
      {
        name: 'user-api billing proxy module',
        regex: /import\s+\{\s*BillingProxyModule\s*\}\s+from\s+['"]\.\/billing\/billing-proxy\.module['"]/,
      },
      {
        name: 'user-api payment proxy module',
        regex: /import\s+\{\s*PaymentProxyModule\s*\}\s+from\s+['"]\.\/payment\/payment-proxy\.module['"]/,
      },
    ],
    forbidden: [
      {
        name: 'local BillingModule in user-api AppModule',
        regex: /import\s+\{\s*BillingModule\s*\}\s+from\s+['"]\.\/billing\/billing\.module['"]/,
      },
      {
        name: 'local PaymentModule in user-api AppModule',
        regex: /import\s+\{\s*PaymentModule\s*\}\s+from\s+['"]\.\/payment\/payment\.module['"]/,
      },
      {
        name: 'billing runtime module in user-api AppModule',
        regex: /billing-runtime\/billing-runtime\.module/,
      },
      {
        name: 'payment runtime module in user-api AppModule',
        regex: /billing-runtime\/payment-runtime\.module/,
      },
    ],
  },
];

function walk(dir, files = []) {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoredSegments.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, files);
    } else if (entry.isFile() && fullPath.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

function relative(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

const violations = [];

for (const scanRoot of scanRoots) {
  for (const file of walk(path.join(root, scanRoot))) {
    const rel = relative(file);
    if (allowList.has(rel) || rel.endsWith('.spec.ts')) continue;

    const source = fs.readFileSync(file, 'utf8');
    const lines = source.split(/\r?\n/);
    for (const pattern of patterns) {
      for (const match of source.matchAll(new RegExp(pattern.regex, 'g'))) {
        const line = source.slice(0, match.index).split(/\r?\n/).length;
        violations.push({
          file: rel,
          line,
          pattern: pattern.name,
          text: lines[line - 1]?.trim() ?? '',
        });
      }
    }
  }
}

for (const envFile of envFiles) {
  const fullPath = path.join(root, envFile);
  if (!fs.existsSync(fullPath)) continue;
  const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=/);
    if (match && forbiddenEnvKeys.has(match[1])) {
      violations.push({
        file: envFile,
        line: index + 1,
        pattern: 'forbidden user env key',
        text: line.trim(),
      });
    }
  });
}

const packagePath = path.join(root, 'apps/api/package.json');
if (fs.existsSync(packagePath)) {
  const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = packageJson[section] ?? {};
    for (const name of Object.keys(deps)) {
      if (!forbiddenPackageDependencies.has(name)) continue;
      violations.push({
        file: 'apps/api/package.json',
        line: 1,
        pattern: 'forbidden user-api dependency',
        text: `${section}.${name} belongs to billing/admin/publisher implementation`,
      });
    }
  }
}

const schemaPath = path.join(root, 'apps/api/prisma/schema.prisma');
if (fs.existsSync(schemaPath)) {
  const source = fs.readFileSync(schemaPath, 'utf8');
  const lines = source.split(/\r?\n/);
  for (const model of forbiddenPrismaModels) {
    const regex = new RegExp(`^model\\s+${model}\\b`, 'm');
    const match = source.match(regex);
    if (!match) continue;
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    violations.push({
      file: 'apps/api/prisma/schema.prisma',
      line,
      pattern: 'forbidden user prisma model',
      text: lines[line - 1]?.trim() ?? '',
    });
  }
}

const forbiddenMigrationTablesAfterPrune = [
  'admin_roles',
  'admin_members',
  'admin_activity_logs',
  'alerts',
  'alert_events',
  'products',
  'plans',
  'orders',
  'payment_provider_instances',
  'balance_transactions',
  'balance_consumption_allocations',
  'token_usage',
  'channels',
  'gateway_billing_events',
];

const migrationsDir = path.join(root, 'apps/api/prisma/migrations');
const migrationBoundaryCutoff = '20260610000300_prune_user_domain_legacy_tables';
if (fs.existsSync(migrationsDir)) {
  for (const entry of fs.readdirSync(migrationsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name <= migrationBoundaryCutoff) continue;
    const migrationPath = path.join(migrationsDir, entry.name, 'migration.sql');
    if (!fs.existsSync(migrationPath)) continue;
    const source = fs.readFileSync(migrationPath, 'utf8');
    const lines = source.split(/\r?\n/);
    for (const tableName of forbiddenMigrationTablesAfterPrune) {
      const regex = new RegExp(`["']?${tableName}["']?`, 'i');
      const match = source.match(regex);
      if (!match) continue;
      const line = source.slice(0, match.index).split(/\r?\n/).length;
      violations.push({
        file: relative(migrationPath),
        line,
        pattern: 'forbidden user migration table after domain prune',
        text: lines[line - 1]?.trim() ?? '',
      });
    }
  }
}

for (const check of runtimeBoundaryChecks) {
  const fullPath = path.join(root, check.file);
  if (!fs.existsSync(fullPath)) {
    violations.push({
      file: check.file,
      line: 1,
      pattern: 'runtime ownership boundary',
      text: 'required runtime file is missing',
    });
    continue;
  }
  const source = fs.readFileSync(fullPath, 'utf8');
  const lines = source.split(/\r?\n/);
  for (const rule of check.required) {
    if (!rule.regex.test(source)) {
      violations.push({
        file: check.file,
        line: 1,
        pattern: `missing ${rule.name}`,
        text: 'user-api must proxy billing/payment to codesphere-billing',
      });
    }
  }
  for (const rule of check.forbidden) {
    const match = source.match(rule.regex);
    if (!match) continue;
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    violations.push({
      file: check.file,
      line,
      pattern: rule.name,
      text: lines[line - 1]?.trim() ?? '',
    });
  }
}

if (violations.length > 0) {
  console.error('DB boundary check failed. Use the owning service API instead of cross-DB Prisma access.');
  for (const item of violations) {
    console.error(`- ${item.file}:${item.line} ${item.pattern}: ${item.text}`);
  }
  process.exit(1);
}

console.log('DB boundary check passed.');
