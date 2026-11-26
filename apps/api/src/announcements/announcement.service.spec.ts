import {
  isAnnouncementCurrentlyVisible,
  isAnnouncementRetained,
  isImportantAnnouncementType,
  AnnouncementService,
} from './announcement.service';
import { selectRecipients } from './announcement-audience.service';

describe('announcement policy', () => {
  const now = new Date('2026-10-22T08:00:00Z');
  const row = {
    isActive: true,
    startAt: null as Date | null,
    endAt: null as Date | null,
  };
  it('uses only important notices for banners and respects both scheduling boundaries', () => {
    expect(isImportantAnnouncementType('important')).toBe(true);
    expect(isImportantAnnouncementType('normal')).toBe(false);
    expect(isAnnouncementCurrentlyVisible(row, now)).toBe(true);
    expect(
      isAnnouncementCurrentlyVisible(
        { ...row, startAt: new Date(now.getTime() + 1) },
        now,
      ),
    ).toBe(false);
    expect(isAnnouncementCurrentlyVisible({ ...row, endAt: now }, now)).toBe(
      false,
    );
  });
  it('retains published history but hides withdrawn announcements regardless of read state', () => {
    expect(isAnnouncementRetained(row, false, now)).toBe(true);
    expect(
      isAnnouncementRetained({ ...row, isActive: false }, false, now),
    ).toBe(false);
    expect(isAnnouncementRetained({ ...row, isActive: false }, true, now)).toBe(
      false,
    );
  });
  const users = [
    { id: 'p', identity: 'plan' },
    { id: 'a', identity: 'api' },
    { id: 'f', identity: 'free' },
  ];
  it('matches one normalized identity and deduplicates segment fallback', () => {
    expect(selectRecipients('api', users)).toEqual(['a']);
    expect(selectRecipients('plan', users, ['p', 'a'])).toEqual(['p']);
    expect(selectRecipients('free', users, ['p', 'a', 'p', 'unknown'])).toEqual(
      ['p', 'a'],
    );
    expect(selectRecipients('all', users, [])).toEqual([]);
  });
  it('rejects malformed and duplicate snapshots before storage', async () => {
    const service = new AnnouncementService(
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.replaceAll({ items: [], version: 0 })).rejects.toThrow(
      'version',
    );
    await expect(
      service.replaceAll({ items: [{ id: 'bad' }], version: 1 }),
    ).rejects.toThrow('id/revision');
  });
});
