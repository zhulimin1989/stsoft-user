import { FastifyReply } from 'fastify';

/** 与登录写 Cookie 使用同一组属性，否则浏览器不会清掉 SameSite=Strict 的会话。 */
export function sessionCookieOptions(path: string) {
  const isProduction = process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict' as const,
    path,
  };
}

export function clearSessionCookies(reply: FastifyReply): void {
  reply.clearCookie('access_token', sessionCookieOptions('/'));
  reply.clearCookie('refresh_token', sessionCookieOptions('/api/auth'));
}
