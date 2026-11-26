// Test-only extensions of the owned User host; actual controllers, JWT strategy and Tenant service.
function definitions(src,r,controllers,providers,config){
 const enabled=process.env.EAC_LEGACY_HTTP_ENABLED==='true';const provider={calls:0,outcome:'consistent',verifyEnterprise:async()=>{provider.calls++;return{outcome:provider.outcome};}};
 if(!enabled)return{enabled,provider};
 const {UseGuards}=r('@nestjs/common'),{JwtAuthGuard}=src('common/guards/jwt-auth.guard.ts');
 for(const [file,name] of [['verification/verification.controller.ts','VerificationController'],['tenant/tenant.controller.ts','TenantController'],['payment/payment-proxy.controller.ts','PaymentProxyController']]){const c=src(file)[name];UseGuards(JwtAuthGuard)(c);controllers.push(c);}
 for(const [file,name] of [['auth/jwt.strategy.ts','JwtStrategy'],['common/guards/jwt-auth.guard.ts','JwtAuthGuard'],['common/rate-limit/rate-limit.service.ts','RateLimitService'],['tenant/tenant.repository.ts','TenantRepository'],['tenant/tenant.service.ts','TenantService'],['tenant/workspace-mirror-outbox.service.ts','WorkspaceMirrorOutboxService'],['billing/billing-portal.client.ts','BillingPortalClient']])providers.push(src(file)[name]);
 providers.push({provide:src('auth/auth0-verifier.service.ts').Auth0VerifierService,useValue:{verify:async()=>null}},{provide:src('redis/redis.service.ts').RedisService,useValue:{get:async()=>null,set:async()=>'OK',del:async()=>0,eval:async()=>1}});
 if(!config.get('JWT_SECRET'))throw Error('explicit owned JWT issuer key required');return{enabled,provider};
}
async function register(fastify,module,prisma,config,owned,state,r,src){
 if(!state.enabled)return;await fastify.register(r('@fastify/cookie'));
 const jwt=r('jsonwebtoken');
 const user=async req=>{const payload=jwt.verify(req.cookies.access_token,config.get('JWT_SECRET'));if(payload.adminId||!owned.has(payload.sub))throw Error('unowned user');const u=await prisma.user.findUniqueOrThrow({where:{id:payload.sub}});if(!u.isActive||u.deletedAt)throw Error('inactive');return u;};
 fastify.post('/_fixture/login',async req=>{if(!owned.has(req.body.userId))throw Error('unowned user');return{token:jwt.sign({sub:req.body.userId},config.get('JWT_SECRET'),{expiresIn:'2h'})};});
 fastify.post('/_fixture/provider',async req=>{if(!['consistent','inconsistent','not_found','provider_unavailable'].includes(req.body.outcome))throw Error('bad provider outcome');state.provider.outcome=req.body.outcome;return{ok:true,calls:state.provider.calls};});
 fastify.get('/api/user/profile',async(req,reply)=>{try{const u=await user(req);return{code:0,data:{id:u.id,nickname:u.nickname,role:u.role,email:u.email,phone:u.phone,isActive:u.isActive,createdAt:u.createdAt}};}catch{return reply.code(401).send({code:'AUTH_UNAUTHORIZED'});}});
 fastify.post('/_fixture/legacy-state',async req=>{if(!owned.has(req.body.userId))throw Error('unowned user');const userId=req.body.userId;return{
  verification:await prisma.userVerification.findFirst({where:{userId,type:'ENTERPRISE',releasedAt:null}}),applications:await prisma.enterpriseOnboardingApplication.findMany({where:{userId}}),
  claims:await prisma.enterpriseSubjectClaim.count({where:{userId}}),provisionings:await prisma.enterpriseAccountProvisioning.findMany({where:{userId}}),jobs:await prisma.onboardingProvisioningOutbox.findMany({where:{userId}}),
  providerCalls:state.provider.calls,agreements:await prisma.userAgreementConsent.findMany({where:{userId}}),events:await prisma.userVerificationEvent.findMany({where:{userId}})};});
 fastify.post('/_fixture/legacy-process',async req=>{if(!owned.has(req.body.userId))throw Error('unowned user');const v=await prisma.userVerification.findFirstOrThrow({where:{userId:req.body.userId,type:'ENTERPRISE',releasedAt:null}});const job=await prisma.onboardingProvisioningOutbox.findUniqueOrThrow({where:{idempotencyKey:'ent-prov:'+v.id}});const result=await module.get(src('verification/enterprise-provisioning-outbox.service.ts').EnterpriseProvisioningOutboxService).processOne(job.id);return{status:result.status,attempts:result.attempts};});
}
module.exports={definitions,register};
