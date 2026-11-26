import { resolvePrismaDatasourceUrl } from './prisma.service';

function makeConfig(values: Record<string, string | undefined>) {
  return {
    get: jest.fn((key: string) => values[key]),
  };
}

describe('resolvePrismaDatasourceUrl', () => {
  it('uses DATABASE_URL for the api runtime', () => {
    const url = resolvePrismaDatasourceUrl({
      RUIDONG_SERVICE: 'api',
      DATABASE_URL: 'postgresql://admin-db',
    } as NodeJS.ProcessEnv);

    expect(url).toBe('postgresql://admin-db');
  });

  it('lets ConfigService values override process env', () => {
    const url = resolvePrismaDatasourceUrl(
      {
        RUIDONG_SERVICE: 'api',
        DATABASE_URL: 'postgresql://env-admin-db',
      } as NodeJS.ProcessEnv,
      makeConfig({
        DATABASE_URL: 'postgresql://config-admin-db',
      }),
    );

    expect(url).toBe('postgresql://config-admin-db');
  });
});
