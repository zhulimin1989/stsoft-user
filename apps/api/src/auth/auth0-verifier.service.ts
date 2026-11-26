import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import jwksRsa from 'jwks-rsa';

export interface Auth0VerifiedProfile {
  sub: string;
  email?: string;
  emailVerified?: boolean;
  connection?: string;
  identityProvider?: string;
  organizationId?: string;
}

@Injectable()
export class Auth0VerifierService {
  private readonly logger = new Logger(Auth0VerifierService.name);
  private readonly domain: string;
  private readonly audience: string;
  private jwksClient: jwksRsa.JwksClient | null = null;

  constructor(private readonly config: ConfigService) {
    this.domain = this.config.get<string>('AUTH0_DOMAIN') || '';
    this.audience = this.config.get<string>('AUTH0_AUDIENCE') || '';
    if (this.domain) {
      this.jwksClient = jwksRsa({
        jwksUri: `https://${this.domain}/.well-known/jwks.json`,
        cache: true,
        cacheMaxAge: 600000,
      });
    }
  }

  async verify(token: string): Promise<Auth0VerifiedProfile | null> {
    if (!this.domain || !this.jwksClient) return null;

    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || typeof decoded === 'string') return null;

    let signingKey: string;
    try {
      const key = await this.jwksClient.getSigningKey(decoded.header.kid);
      signingKey = key.getPublicKey();
    } catch (err) {
      this.logger.debug(`Failed to get signing key: ${err}`);
      return null;
    }

    // Access tokens use the API audience; ID tokens use the Auth0 client id.
    // Never verify without an audience, otherwise tokens minted for another
    // Auth0 application in the same tenant could be accepted here.
    const clientId = this.config.get<string>('AUTH0_CLIENT_ID')?.trim() || '';
    const audiences = [this.audience.trim(), clientId]
      .filter((value): value is string => value.length > 0)
      .filter((value, i, arr) => arr.indexOf(value) === i);
    if (audiences.length === 0) {
      this.logger.debug('Auth0 token verification failed: no allowed audiences configured');
      return null;
    }

    for (const aud of audiences) {
      try {
        const payload = jwt.verify(token, signingKey, {
          algorithms: ['RS256'],
          issuer: `https://${this.domain}/`,
          audience: aud,
        }) as jwt.JwtPayload;

        return this.toVerifiedProfile(payload);
      } catch {
        continue;
      }
    }

    this.logger.debug('Auth0 token verification failed for all audience options');
    return null;
  }

  private toVerifiedProfile(payload: jwt.JwtPayload): Auth0VerifiedProfile {
    const sub = payload.sub!;
    const identityProvider = this.identityProviderFromSubject(sub);
    return {
      sub,
      email: this.stringClaim(payload, 'email'),
      emailVerified:
        typeof payload.email_verified === 'boolean' ? payload.email_verified : undefined,
      connection: this.extractConnection(payload, identityProvider),
      identityProvider,
      organizationId: this.stringClaim(payload, 'org_id'),
    };
  }

  private extractConnection(
    payload: jwt.JwtPayload,
    identityProvider: string | undefined,
  ): string | undefined {
    const configuredClaim = this.config.get<string>('AUTH0_CONNECTION_CLAIM')?.trim();
    const fromConfiguredClaim = configuredClaim ? this.stringClaim(payload, configuredClaim) : undefined;
    if (fromConfiguredClaim) return fromConfiguredClaim;

    const directConnection = this.stringClaim(payload, 'connection');
    if (directConnection) return directConnection;

    if (identityProvider === 'auth0') {
      return this.config.get<string>('AUTH0_DB_CONNECTION')?.trim() || undefined;
    }

    return identityProvider;
  }

  private identityProviderFromSubject(sub: string | undefined): string | undefined {
    const prefix = sub?.split('|', 1)[0]?.trim();
    return prefix || undefined;
  }

  private stringClaim(payload: jwt.JwtPayload, claim: string): string | undefined {
    const value = payload[claim];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }
}
