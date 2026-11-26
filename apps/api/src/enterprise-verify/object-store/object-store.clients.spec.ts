import { AliyunOssObjectStoreClient } from './aliyun-oss-object-store.client';
import { S3ObjectStoreClient } from './s3-object-store.client';

const mockOss = { put: jest.fn(), get: jest.fn(), delete: jest.fn(), signatureUrl: jest.fn() };
const mockSend = jest.fn();
jest.mock('ali-oss', () => ({ __esModule: true, default: jest.fn(() => mockOss) }));
jest.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = mockSend; },
  PutObjectCommand: class { constructor(public input: unknown) {} },
  GetObjectCommand: class { constructor(public input: unknown) {} },
  DeleteObjectCommand: class { constructor(public input: unknown) {} },
}));
jest.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: jest.fn(async () => 'https://fixture.invalid/private') }));

const config = { bucket: 'fixture-private', region: 'fixture-region', credentials: { accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret' } };
beforeEach(() => jest.clearAllMocks());
it('OSS contract preserves private bytes, MIME, delete and error propagation without fallback', async () => {
  const client = new AliyunOssObjectStoreClient({ ...config, provider: 'aliyun_oss' });
  const body = Buffer.from('%PDF-1.4'); mockOss.get.mockResolvedValue({ content: body }); mockOss.signatureUrl.mockReturnValue('https://fixture.invalid/private');
  await client.putObject({ key: 'fixture/file.pdf', body, contentType: 'application/pdf' });
  expect(mockOss.put).toHaveBeenCalledWith('fixture/file.pdf', body, { headers: { 'Content-Type': 'application/pdf' } });
  expect(await client.readObject('fixture/file.pdf')).toEqual(body);
  await client.deleteObject('fixture/file.pdf'); expect(mockOss.delete).toHaveBeenCalledWith('fixture/file.pdf');
  expect(await client.getDownloadUrl('fixture/file.pdf', 10)).toBe('https://fixture.invalid/private');
  mockOss.delete.mockRejectedValue(new Error('fixture delete failure'));
  await expect(client.deleteObject('fixture/file.pdf')).rejects.toThrow('fixture delete failure');
});
it('S3 contract consumes chunked bytes, uses delete, and preserves SDK errors', async () => {
  const client = new S3ObjectStoreClient({ ...config, provider: 's3' });
  const body = Buffer.from('%PDF-1.4');
  mockSend.mockResolvedValue({ Body: (async function* () { yield body.subarray(0, 3); yield body.subarray(3); })() });
  await client.putObject({ key: 'fixture/file.pdf', body, contentType: 'application/pdf' });
  expect(mockSend.mock.calls[0][0].input).toMatchObject({ Bucket: config.bucket, Key: 'fixture/file.pdf', Body: body, ContentType: 'application/pdf' });
  expect(await client.readObject('fixture/file.pdf')).toEqual(body);
  await client.deleteObject('fixture/file.pdf'); expect(mockSend.mock.calls[2][0].input).toEqual({ Bucket: config.bucket, Key: 'fixture/file.pdf' });
  expect(await client.getDownloadUrl('fixture/file.pdf', 10)).toBe('https://fixture.invalid/private');
  mockSend.mockRejectedValue(new Error('fixture s3 failure')); await expect(client.readObject('fixture/file.pdf')).rejects.toThrow('fixture s3 failure');
});
