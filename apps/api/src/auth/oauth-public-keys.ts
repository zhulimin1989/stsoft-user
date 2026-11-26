/**
 * 可下发给前端的 OAuth **公开**参数白名单（拼 authorize URL / 密码重置用）。
 * 仅公开参数：域名、clientId、连接名、appHost、appId、微信 connection。
 * 严禁加入任何 Secret（client secret / app secret 留后端 env，不下发、不公开返回）。
 * admin 原子部署快照入站(PUT /deployment-config)与公开下发(GET /auth/config)两端都按此白名单过滤。
 */
export const OAUTH_PUBLIC_KEYS = [
  'auth0Domain',
  'auth0ClientId',
  'auth0DbConnection',
  'logtoAppHost',
  'logtoAppId',
  'logtoWechatConnectorId',
] as const;

export type OAuthPublicKey = (typeof OAUTH_PUBLIC_KEYS)[number];
