// Owned child process for actual HTTP commit-boundary interruption tests.
const path = require('path');
const { createRequire } = require('module');
const apiRoot = path.resolve(__dirname, '../../..');
const r = createRequire(path.join(apiRoot, 'package.json'));
r('ts-node').register({ project: path.join(apiRoot, 'tsconfig.json'), transpileOnly: true });
r('reflect-metadata');
const { ConfigService } = r('@nestjs/config');
const { Test } = r('@nestjs/testing');
const { FastifyAdapter } = r('@nestjs/platform-fastify');
const src = relative => r(path.join(apiRoot, 'src', relative));
const { PrismaService } = src('prisma/prisma.service.ts');
const { CryptoService } = src('common/security/crypto.service.ts');
const { EnterpriseAdminCreationInternalController } = src('internal/enterprise-admin-creation-internal.controller.ts');
const { EnterpriseProvisioningService } = src('verification/enterprise-provisioning.service.ts');
const { EnterpriseAdminAuditService } = src('enterprise-admin/enterprise-admin-audit.service.ts');
const { HttpExceptionFilter } = src('common/filters/http-exception.filter.ts');
async function main() {
  const values = JSON.parse(process.env.EAC_OWNED_FIXTURE_CONFIG);
  if (!/test/i.test(new URL(values.DATABASE_URL).pathname) || new URL(values.BILLING_SERVICE_URL).hostname !== '127.0.0.1') throw new Error('Owned scratch fixtures only');
  const config = new ConfigService(values), prisma = new PrismaService(config, new CryptoService(config));
  await prisma.$connect();
  const mode = process.argv[2];
  const workerJobId = process.env.EAC_OWNED_WORKER_JOB_ID, workerVerificationId = process.env.EAC_OWNED_WORKER_VERIFICATION_ID;
  let interrupted = false;
  const wait = stage => new Promise(resolve => { process.send({ stage }); process.once('message', resolve); });
  const instrumented = new Proxy(prisma, { get(target, property) {
    if (property === '$transaction') return async (fn, options) => {
      if (typeof fn !== 'function') return prisma.$transaction(fn, options);
      let postBoundary = false;
      const result = await prisma.$transaction(async tx => {
        const value = await fn(tx);
        if (!interrupted && typeof value === 'string' && mode === 'precommit') { interrupted = true; await wait('precommit'); }
        if (!interrupted && workerJobId) {
          if (mode === 'before_job_success' && value?.status === 'SUCCEEDED') { interrupted = true; await wait(mode); }
          if (mode === 'after_tenant' && value?.slug === `enterprise-${workerVerificationId}`) postBoundary = true;
          if (mode === 'after_account_ref' || mode === 'after_active') {
            const [p] = await tx.$queryRaw`SELECT status,billing_account_id FROM enterprise_account_provisionings WHERE verification_id=${workerVerificationId}`;
            postBoundary = mode === 'after_account_ref' ? Boolean(p?.billing_account_id && p.status === 'PROVISIONING') : p?.status === 'ACTIVE';
          }
        }
        return value;
      }, { ...options, timeout: 15000 });
      if (!interrupted && typeof result === 'string' && mode === 'postcommit') { interrupted = true; await wait('postcommit'); }
      if (!interrupted && postBoundary) { interrupted = true; await wait(mode); }
      return result;
    };
    const value = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const definitions = [
    ['common/security/phone-lookup.service.ts', 'PhoneLookupService'], ['verification/enterprise-subject-key.service.ts', 'EnterpriseSubjectKeyService'],
    ['enterprise-subject/enterprise-subject-claim.service.ts', 'EnterpriseSubjectClaimService'], ['enterprise-subject/enterprise-owner-eligibility.service.ts', 'EnterpriseOwnerEligibilityService'],
    ['billing/billing-internal.client.ts', 'BillingInternalClient'], ['billing/billing-provisioning.client.ts', 'BillingEnterpriseAccountClient'],
    ['billing/billing-provisioning.client.ts', 'BillingProvisioningClient'], ['runtime-config/runtime-config.service.ts', 'RuntimeConfigService'],
    ['enterprise-verify/object-store/object-store.factory.ts', 'ObjectStoreFactory'], ['enterprise-admin/enterprise-admin-upload.service.ts', 'EnterpriseAdminUploadService'],
    ['enterprise-admin/enterprise-admin-audit.service.ts', 'EnterpriseAdminAuditService'], ['enterprise-admin/enterprise-admin-completion.service.ts', 'EnterpriseAdminCompletionService'],
    ['enterprise-admin/enterprise-admin-recovery-policy.service.ts', 'EnterpriseAdminRecoveryPolicyService'], ['internal/enterprise-admin-recovery.service.ts', 'EnterpriseAdminRecoveryService'],
    ['internal/enterprise-admin-admission.service.ts', 'EnterpriseAdminAdmissionService'], ['verification/enterprise-provisioning-outbox.service.ts', 'EnterpriseProvisioningOutboxService'],
    ['verification/enterprise-provisioning.service.ts', 'EnterpriseProvisioningService'], ['internal/enterprise-admin-creation-internal.service.ts', 'EnterpriseAdminCreationInternalService'],
    ['internal/internal-token.guard.ts', 'InternalTokenGuard'], ['internal/forwarded-admin-permission.guard.ts', 'ForwardedAdminPermissionGuard'],
    ['internal/enterprise-admin-access.guard.ts', 'EnterpriseAdminAccessGuard'],
  ];
  const controllers = [EnterpriseAdminCreationInternalController], extra = [];
  const legacyHelper = require('./enterprise-legacy-portal.fixture.cjs');
  const legacy = legacyHelper.definitions(src,r,controllers,extra,config);
  if (process.env.EAC_PROXY_FIXTURE_OUTPUT_ROOT) {
    const { UserAdminInternalController } = src('internal/user-admin-internal.controller.ts');
    const { UserAdminInternalService } = src('internal/user-admin-internal.service.ts');
    const { VerificationService } = src('verification/verification.service.ts');
    const { RuntimeConfigService } = src('runtime-config/runtime-config.service.ts');
    const { EnterpriseVerificationFileService } = src('enterprise-verify/enterprise-verification-file.service.ts');
    const { EnterpriseProvisioningService } = src('verification/enterprise-provisioning.service.ts');
    const { BillingEnterpriseAccountClient } = src('billing/billing-provisioning.client.ts');
    const { BillingAccountClient } = src('billing/billing-account.client.ts');
    const { EnterpriseSubjectClaimService } = src('enterprise-subject/enterprise-subject-claim.service.ts');
    controllers.push(UserAdminInternalController);
    extra.push(EnterpriseVerificationFileService, BillingAccountClient, { provide: UserAdminInternalService, useValue: {} },
      { provide: VerificationService, inject: [PrismaService, ConfigService, RuntimeConfigService, EnterpriseVerificationFileService, EnterpriseProvisioningService, BillingEnterpriseAccountClient, EnterpriseSubjectClaimService],
        useFactory: (p,c,r,f,v,b,s) => new VerificationService(p,c,{},r,legacy.provider,f,v,b,s) });
  }
  const module = await Test.createTestingModule({ controllers, providers: [
    { provide: ConfigService, useValue: config }, { provide: PrismaService, useValue: instrumented }, { provide: CryptoService, useValue: new CryptoService(config) },
    ...definitions.map(([file, name]) => src(file)[name]), ...extra, { provide: 'ENTERPRISE_PROVISIONING_SERVICE', useExisting: EnterpriseProvisioningService },
  ] }).compile();
  const app = module.createNestApplication(new FastifyAdapter({ forceCloseConnections: true }), { logger: false });
  app.setGlobalPrefix('api'); app.useGlobalFilters(new HttpExceptionFilter(module.get(EnterpriseAdminAuditService)));
  const { registerEnterpriseMultipart } = src('enterprise-verify/strict-license-multipart.ts'); registerEnterpriseMultipart(app.getHttpAdapter().getInstance(), config);
  if (process.env.EAC_PROXY_FIXTURE_OUTPUT_ROOT) {
    const fs = require('fs'), fastify = app.getHttpAdapter().getInstance(), owned = new Set();
    const { PhoneLookupService } = src('common/security/phone-lookup.service.ts');
    const { EnterpriseProvisioningOutboxService } = src('verification/enterprise-provisioning-outbox.service.ts');
    fastify.addHook('onRequest', async(req,reply) => { if(req.url.startsWith('/_fixture/') && req.headers['x-fixture-token'] !== 'eac7-user-control') reply.code(403).send({error:'forbidden'}); });
    fastify.post('/_fixture/seed', async req => {
      const user = await prisma.user.create({data:{id:require('crypto').randomUUID(),password:'unused',nickname:'未个人实名',...module.get(PhoneLookupService).writeData(req.body.phone)}}); owned.add(user.id);
      const tenant = await prisma.tenant.create({data:{name:'个人原主区',type:'personal',ownerUserId:user.id,slug:'personal-'+user.id}});
      await prisma.tenantMember.create({data:{tenantId:tenant.id,userId:user.id,role:'owner'}}); await prisma.user.update({where:{id:user.id},data:{currentTenantId:tenant.id}});
      let personalKeyId=null;
      if(req.body.withAssets===true){
        const key=await prisma.apiKey.create({data:{userId:user.id,tenantId:tenant.id,name:'既有个人Key',prefix:'owned_existing',keyHash:require('crypto').createHash('sha256').update(user.id).digest('hex'),provisioningStatus:'ACTIVE',provisioningSequence:3,billingProvisionedSequence:3,isActive:true,budgetUsd:'99.125',rateLimitRpm:42}});personalKeyId=key.id;
        await prisma.userIdentity.create({data:{userId:user.id,provider:'fixture-existing-registration',subject:require('crypto').randomUUID(),raw:'{}'}});
        await prisma.userAgreementConsent.create({data:{userId:user.id,agreement:'RECHARGE',version:'owned-prior-version',agreedAt:new Date('2026-01-01T00:00:00Z')}});
      }
      let tokenPlanKeyId=null,tokenPlanEntitlementId=null;
      if(req.body.withLegacyAssets===true){tokenPlanEntitlementId=require('crypto').randomUUID();const key=await prisma.apiKey.create({data:{userId:user.id,tenantId:tenant.id,name:'既有TokenPlan Key',prefix:'owned_tokenplan',keyHash:require('crypto').createHash('sha256').update(user.id+'-tokenplan').digest('hex'),codingPlanEntitlementId:tokenPlanEntitlementId,provisioningStatus:'ACTIVE',provisioningSequence:4,billingProvisionedSequence:4,isActive:true,budgetUsd:'55.5',rateLimitRpm:21}});tokenPlanKeyId=key.id;}
      return {userId:user.id,personalTenantId:tenant.id,personalKeyId,tokenPlanKeyId,tokenPlanEntitlementId};
    });
    fastify.post('/_fixture/assets',async req=>{if(!owned.has(req.body.userId))throw Error('unowned user');const userId=req.body.userId;
      const user=await prisma.user.findUniqueOrThrow({where:{id:userId},select:{id:true,currentTenantId:true,isActive:true,role:true}});
      const personal=await prisma.tenant.findUniqueOrThrow({where:{slug:'personal-'+userId}});
      return {user,personal,personalMembers:await prisma.tenantMember.findMany({where:{tenantId:personal.id},orderBy:{id:'asc'}}),
        apiKeys:await prisma.apiKey.findMany({where:{userId},orderBy:{id:'asc'},select:{id:true,tenantId:true,codingPlanEntitlementId:true,name:true,prefix:true,keyHash:true,isActive:true,provisioningStatus:true,provisioningSequence:true,billingProvisionedSequence:true,budgetUsd:true,rateLimitRpm:true,createdAt:true}}),
        identities:await prisma.userIdentity.findMany({where:{userId},orderBy:{id:'asc'},select:{id:true,provider:true,subject:true}}),
        agreements:await prisma.userAgreementConsent.findMany({where:{userId},orderBy:{id:'asc'}}),personalVerificationCount:await prisma.userVerification.count({where:{userId,type:'PERSONAL'}})};
    });
    fastify.post('/_fixture/purchase-eligibility',async req=>{if(!owned.has(req.body.userId))throw Error('unowned user');const userId=req.body.userId,verification=module.get(src('verification/verification.service.ts').VerificationService);
      const root=await prisma.enterpriseAccountProvisioning.findFirstOrThrow({where:{userId,status:'ACTIVE'}}),personal=await prisma.tenant.findUniqueOrThrow({where:{slug:'personal-'+userId}});
      const check=async tenantId=>{try{await verification.assertCanPurchase(userId,{tenantId});return{allowed:true,code:null};}catch(e){return{allowed:false,code:e.getResponse?.()?.code||'unavailable'};}};
      return {enterprise:await check(root.tenantId),personal:await check(personal.id)};
    });
    fastify.post('/_fixture/state', async req => { if(!owned.has(req.body.userId))throw Error('unowned user');
      await prisma.user.update({where:{id:req.body.userId},data:{...(typeof req.body.isActive==='boolean'?{isActive:req.body.isActive}:{}),...(req.body.phone?module.get(PhoneLookupService).writeData(req.body.phone):{})}}); return {ok:true}; });
    fastify.post('/_fixture/process', async req => {
      const request = await prisma.enterpriseAdminCreationRequest.findUniqueOrThrow({where:{verificationId:req.body.verificationId}}); if(!owned.has(request.ownerUserId))throw Error('unowned request');
      const job = await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({where:{idempotencyKey:'ent-prov:'+request.verificationId}});
      const result = await module.get(EnterpriseProvisioningOutboxService).processOne(job.id); return {status:result.status,attempts:result.attempts};
    });
    fastify.post('/_fixture/drop-virgin-job',async req=>{const request=await prisma.enterpriseAdminCreationRequest.findUniqueOrThrow({where:{verificationId:req.body.verificationId}});if(!owned.has(request.ownerUserId))throw Error('unowned request');
      const job=await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({where:{idempotencyKey:'ent-prov:'+request.verificationId}});if(job.status!=='PENDING'||job.attempts!==0)throw Error('not virgin');await prisma.onboardingProvisioningOutbox.delete({where:{id:job.id}});return{ok:true};});
    fastify.post('/_fixture/config', async req => { for(const key of ['ENTERPRISE_ADMIN_CREATION_ENABLED','ADMIN_TO_USER_TOKEN','ADMIN_TO_USER_CONTEXT_SECRET']) if(typeof req.body[key]==='string')config.set(key,req.body[key]); return {ok:true}; });
    fastify.post('/_fixture/stats', async req => {
      if(!owned.has(req.body.userId))throw Error('unowned user'); const userId=req.body.userId;
      const [user,requests,verifications,provisionings,jobs,events] = await Promise.all([prisma.user.findUnique({where:{id:userId},select:{currentTenantId:true}}),prisma.enterpriseAdminCreationRequest.findMany({where:{ownerUserId:userId}}),
        prisma.userVerification.findMany({where:{userId},select:{id:true,type:true,status:true}}),prisma.enterpriseAccountProvisioning.findMany({where:{userId},select:{status:true,tenantId:true,billingAccountId:true}}),
        prisma.onboardingProvisioningOutbox.findMany({where:{userId},select:{id:true,status:true,attempts:true,payload:true,source:true}}),prisma.enterpriseAdminCreationEvent.findMany({where:{request:{ownerUserId:userId}},select:{action:true,operatorId:true,correlationId:true}})]);
      return {user,requests,verifications,provisionings,jobs,events};
    });
    await legacyHelper.register(fastify,module,prisma,config,owned,legacy,r,src);
    await app.listen(0,'127.0.0.1'); fs.writeFileSync(path.join(process.env.EAC_PROXY_FIXTURE_OUTPUT_ROOT,'user-http-endpoint.json'),JSON.stringify({url:await app.getUrl()}));
    const timer=setInterval(async()=>{if(!fs.existsSync(path.join(process.env.EAC_PROXY_FIXTURE_OUTPUT_ROOT,'stop-user-http')))return;clearInterval(timer);await app.close();await prisma.$disconnect();},200);
  } else await app.listen(0, '127.0.0.1');
  process.send?.({ stage: 'ready', url: await app.getUrl(), pid: process.pid });
  if (workerJobId) {
    process.send({ stage: 'worker_started' });
    const { EnterpriseProvisioningOutboxService } = src('verification/enterprise-provisioning-outbox.service.ts');
    const result = await module.get(EnterpriseProvisioningOutboxService).processOne(workerJobId);
    process.send({ stage: 'worker_done', status: result?.status });
    await app.close(); await prisma.$disconnect(); process.disconnect();
  }
}
main().catch(error => { process.send?.({ stage: 'error', message: error.message }); console.error('Owned User HTTP fixture failed'); process.exitCode = 1; });
