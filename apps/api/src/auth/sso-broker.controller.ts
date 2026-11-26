import { Controller, Get, HttpCode, Post, Body, Query, Req, Res } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../common/decorators/public.decorator';
import { AuthService } from './auth.service';
import { clearSessionCookies } from './session-cookies';
import {
  SsoAuthorizeQuery,
  SsoBrokerService,
  SsoLogoutQuery,
  SsoTokenRequest,
} from './sso-broker.service';

@Controller()
export class SsoBrokerController {
  constructor(
    private readonly broker: SsoBrokerService,
    private readonly authService: AuthService,
  ) {}

  @Public()
  @Get('.well-known/openid-configuration')
  discovery() {
    return this.broker.discovery();
  }

  @Public()
  @Get('sso/authorize')
  async authorize(
    @Req() request: FastifyRequest,
    @Query() query: SsoAuthorizeQuery,
    @Res() response: FastifyReply,
  ): Promise<void> {
    const location = await this.broker.authorize(request, query);
    response.code(302).redirect(location);
  }

  @Public()
  @Get('sso/logout')
  async logout(
    @Req() request: FastifyRequest,
    @Query() query: SsoLogoutQuery,
    @Res() response: FastifyReply,
  ): Promise<void> {
    const location = this.broker.logoutLocation(query);
    const refreshToken = request.cookies?.refresh_token;
    if (refreshToken) {
      await this.authService.logout(refreshToken);
    }
    clearSessionCookies(response);
    response.code(302).redirect(location);
  }

  @Public()
  @Post('sso/token')
  @HttpCode(200)
  async token(
    @Req() request: FastifyRequest,
    @Body() body: SsoTokenRequest,
  ) {
    return this.broker.token(request, body);
  }

  @Public()
  @Get('sso/jwks.json')
  jwks() {
    // HS256 signatures use the confidential client secret and never publish a key.
    return { keys: [] };
  }
}
