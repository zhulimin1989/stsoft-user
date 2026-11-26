import { PrismaClient, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@ruidong/shared';

const prisma = new PrismaClient();

async function ensurePersonalTenant(user: { id: string; email: string | null; nickname: string }) {
  const name = user.nickname?.trim() || user.email?.split('@')[0] || 'Personal Workspace';
  const tenant = await prisma.tenant.upsert({
    where: { slug: `personal-${user.id}` },
    update: {},
    create: {
      name,
      slug: `personal-${user.id}`,
      type: 'personal',
      ownerUserId: user.id,
    },
  });
  await prisma.tenantMember.upsert({
    where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
    update: { role: 'owner', status: 'active' },
    create: {
      tenantId: tenant.id,
      userId: user.id,
      role: 'owner',
      status: 'active',
    },
  });
  await prisma.user.updateMany({
    where: { id: user.id, currentTenantId: null },
    data: { currentTenantId: tenant.id },
  });
}

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.SEED_ALLOW_PRODUCTION !== 'true') {
    throw new Error(
      'seed.ts refuses to run in NODE_ENV=production. Use service-specific production bootstrap instead.',
    );
  }

  const users = [
    {
      email: 'admin@iruidong.com',
      nickname: '管理员',
      password: 'admin123',
      role: UserRole.ADMIN,
    },
    {
      email: 'test@iruidong.com',
      nickname: '测试用户',
      password: 'user123456',
      role: UserRole.USER,
    },
  ];

  for (const item of users) {
    const password = await bcrypt.hash(item.password, BCRYPT_SALT_ROUNDS);
    const user = await prisma.user.upsert({
      where: { email: item.email },
      update: { password, nickname: item.nickname, role: item.role },
      create: {
        email: item.email,
        nickname: item.nickname,
        password,
        role: item.role,
      },
    });
    await ensurePersonalTenant(user);
  }

  console.log('Seed completed for codesphere-user.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => prisma.$disconnect());
