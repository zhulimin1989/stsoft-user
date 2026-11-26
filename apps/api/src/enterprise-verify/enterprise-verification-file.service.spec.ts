import { PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { EnterpriseVerificationFileService } from './enterprise-verification-file.service';
import { ObjectStoreFactory } from './object-store/object-store.factory';

/** 构造一个内存 mock store + prisma，验证 MIME sniffing / 大小 / 伪装扩展名 / 两阶段落库。 */
function build(configMap: Record<string, string | undefined> = {}) {
  const put = jest.fn().mockResolvedValue(undefined);
  const created: any[] = [];
  const prisma = {
    enterpriseVerificationFile: {
      create: jest.fn(({ data }: any) => {
        created.push(data);
        return Promise.resolve(data);
      }),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  const config = { get: jest.fn((k: string) => configMap[k]) };
  const factory = { create: jest.fn(() => ({ putObject: put, getDownloadUrl: jest.fn() })) };
  const service = new EnterpriseVerificationFileService(
    prisma as any,
    config as any,
    factory as unknown as ObjectStoreFactory,
  );
  return { service, prisma, put, created };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

describe('EnterpriseVerificationFileService', () => {
  afterEach(() => jest.clearAllMocks());

  it('png 上传成功：sniff→落存储→落库(pending 前缀, verificationId=null)', async () => {
    const { service, put, created } = build();
    const res = await service.uploadLicense({
      userId: 'u1',
      filename: 'license.png',
      contentType: 'image/png',
      body: PNG,
    });
    expect(res.licenseFileId).toBeTruthy();
    expect(put).toHaveBeenCalledTimes(1);
    const putArg = put.mock.calls[0][0];
    expect(putArg.contentType).toBe('image/png');
    expect(putArg.key).toContain('/u1/pending/');
    expect(created[0].verificationId).toBeNull();
    expect(created[0].sha256).toHaveLength(64);
  });

  it('jpg / pdf 均支持', async () => {
    const { service } = build();
    await expect(
      service.uploadLicense({ userId: 'u1', filename: 'a.jpg', contentType: 'image/jpeg', body: JPG }),
    ).resolves.toBeDefined();
    await expect(
      service.uploadLicense({ userId: 'u1', filename: 'b.pdf', contentType: 'application/pdf', body: PDF }),
    ).resolves.toBeDefined();
  });

  it('非法扩展名 → 415 license_invalid_type', async () => {
    const { service } = build();
    await expect(
      service.uploadLicense({ userId: 'u1', filename: 'a.txt', contentType: 'text/plain', body: PNG }),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);
  });

  it('伪装扩展名（内容 png、扩展名 pdf）→ 415 license_mime_mismatch', async () => {
    const { service } = build();
    await expect(
      service.uploadLicense({ userId: 'u1', filename: 'fake.pdf', contentType: 'application/pdf', body: PNG }),
    ).rejects.toMatchObject({ response: { code: 'license_mime_mismatch' } });
  });

  it('超大文件 → 413 license_too_large', async () => {
    const { service } = build({ ENTERPRISE_VERIFY_MAX_FILE_BYTES: '4' });
    await expect(
      service.uploadLicense({ userId: 'u1', filename: 'a.png', contentType: 'image/png', body: PNG }),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
  });

  it('assertOwnedActiveFile 拒绝他人/非 active 文件', async () => {
    const { service, prisma } = build();
    prisma.enterpriseVerificationFile.findUnique.mockResolvedValueOnce({
      id: 'f1',
      userId: 'other',
      status: 'active',
    });
    await expect(service.assertOwnedActiveFile('u1', 'f1')).rejects.toMatchObject({
      response: { code: 'license_required' },
    });
  });
});
