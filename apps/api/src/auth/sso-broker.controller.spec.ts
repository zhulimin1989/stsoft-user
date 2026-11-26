import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { SsoBrokerController } from './sso-broker.controller';

describe('SsoBrokerController', () => {
  it('returns HTTP 200 from the OIDC token endpoint', () => {
    const status = Reflect.getMetadata(HTTP_CODE_METADATA, SsoBrokerController.prototype.token);

    expect(status).toBe(200);
  });
});
