import { ConfigService } from '@nestjs/config';
import { auditPhoneRows, BackfillClient, SafeBackfillError } from '../../../prisma/backfill-phone-lookup';
import { buildPlan, parseOptions } from '../../../prisma/reindex-phone-lookup';
import { CryptoService } from './crypto.service';

type Row = { id: string; phone: string | null; phoneLookupKey: string | null; deletedAt: Date | null };

function crypto(key = '42'.repeat(32)) {
  return new CryptoService({ get: <T = string>(name: string) => (name === 'PHONE_LOOKUP_HMAC_KEY' ? key : undefined) as T | undefined } as ConfigService);
}

function client(rows: Row[]): BackfillClient {
  const findMany = jest.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce([]);
  return { user: { findMany } } as unknown as BackfillClient;
}

describe('phone lookup controlled reindex', () => {
  it('turns a populated foreign-key index into a pinned rewrite plan without exposing phone data', async () => {
    const audit = await auditPhoneRows(client([{ id: 'imported-user', phone: '13800138000', phoneLookupKey: '11'.repeat(32), deletedAt: null }]), crypto(),
      { allowMismatchedLookupKeys: true });
    const plan = buildPlan(audit);
    expect(plan).toMatchObject({ inspected: 1, alreadyCurrent: 0, skippedUnsupported: 0, rewrites: 1 });
    expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(plan)).not.toContain('13800138000');
    expect(JSON.stringify(plan)).not.toContain('11'.repeat(32));
  });

  it('keeps normal backfill fail-closed for a populated mismatched key', async () => {
    await expect(auditPhoneRows(client([{ id: 'imported-user', phone: '13800138000', phoneLookupKey: '11'.repeat(32), deletedAt: null }]), crypto()))
      .rejects.toThrow('mismatched phone lookup key');
  });

  it('rejects duplicate canonical phone ownership before generating a plan', async () => {
    await expect(auditPhoneRows(client([
      { id: 'one', phone: '13800138000', phoneLookupKey: '11'.repeat(32), deletedAt: null },
      { id: 'two', phone: '+86 13800138000', phoneLookupKey: '22'.repeat(32), deletedAt: null },
    ]), crypto(), { allowMismatchedLookupKeys: true })).rejects.toThrow('Phone ownership conflict');
  });

  it('requires explicit namespace, count and plan hash for apply', () => {
    expect(() => parseOptions(['--apply'])).toThrow(SafeBackfillError);
    expect(parseOptions(['--apply', '--expected-namespace=raytone-uat-aliyun-shanghai', '--expected-rewrites=1466', `--expected-plan-hash=${'ab'.repeat(32)}`]))
      .toEqual({ mode: 'apply', expectedNamespace: 'raytone-uat-aliyun-shanghai', expectedRewrites: 1466, expectedPlanHash: 'ab'.repeat(32) });
    expect(parseOptions(['--', '--dry-run'])).toEqual({ mode: 'dry-run' });
  });
});
