import { HttpException, HttpStatus } from '@nestjs/common';
import { MemoryRateLimitStore, RateLimitService } from './rate-limit.service';

const create = () => new RateLimitService(new MemoryRateLimitStore());

/** 仅缺少身份的兼容请求保留旧的课程窗口。 */
describe('RateLimitService', () => {
  it('V6.2 A10 replays 2cbd969c-f87a-4161-ba35-5954917ebd25 and its recovery without the old 429', async () => {
    jest.useFakeTimers();
    const svc = create();
    try {
      const turns = [
        '16:56',
        '17:01',
        '17:09',
        '17:13',
        '17:17',
        '17:22',
        '17:26',
        '17:29',
        '17:34',
        '17:38',
        '17:42',
        '20:01',
        '20:11',
        '20:16',
      ];
      for (const at of turns) {
        jest.setSystemTime(new Date('2026-12-17T13:' + at + '+08:00'));
        await svc.assertAllowed(
          'SCI001',
          'assessment-tutor',
          'student',
          at === '16:56',
        );
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['socratic', 30],
    ['assessment-tutor', 30],
    ['lecture', 15],
    ['admin-test', 30],
    ['study-group', 30],
    ['batch-test', 20],
  ] as const)(
    'V6.2 %s isolates trusted identities and expires precisely',
    async (channel, limit) => {
      jest.useFakeTimers({ now: 0 });
      const svc = create();
      try {
        for (let i = 0; i < limit; i++)
          await svc.assertAllowed('course', channel, 'one');
        jest.advanceTimersByTime(52345);
        await expect(
          svc.assertAllowed('course', channel, 'one'),
        ).rejects.toMatchObject({
          status: 429,
          response: { retryAfterMs: 7655 },
        });
        if (channel !== 'batch-test')
          await svc.assertAllowed('course', channel, 'two');
        jest.advanceTimersByTime(7655);
        await svc.assertAllowed('course', channel, 'one');
      } finally {
        jest.useRealTimers();
      }
    },
  );
  it('V6.2 combines independent channels with user and regeneration caps without charging denials', async () => {
    const svc = create();
    for (let i = 0; i < 6; i++)
      await svc.assertAllowed('a', 'socratic', 'u', true);
    await expect(
      svc.assertAllowed('a', 'assessment-tutor', 'u', true),
    ).rejects.toMatchObject({ response: { scope: 'regenerate' } });
    for (let i = 0; i < 24; i++) await svc.assertAllowed('a', 'socratic', 'u');
    await expect(svc.assertAllowed('a', 'socratic', 'u')).rejects.toMatchObject(
      { response: { scope: 'socratic' } },
    );
    for (let i = 0; i < 15; i++) await svc.assertAllowed('a', 'lecture', 'u');
    for (let i = 0; i < 5; i++)
      await svc.assertAllowed('a', 'assessment-tutor', 'u');
    await expect(svc.assertAllowed('b', 'lecture', 'u')).rejects.toMatchObject({
      response: { scope: 'user' },
    });
    await svc.assertAllowed('a', 'lecture', 'other');
  });

  it('第 11 次请求抛 429，不同 courseId 互不影响', async () => {
    const svc = create();
    for (let i = 0; i < 10; i++) {
      await expect(svc.assertAllowed('course-a')).resolves.toBeUndefined();
    }
    await expect(svc.assertAllowed('course-a')).rejects.toThrow(HttpException);
    await svc.assertAllowed('course-a').catch((e: HttpException) => {
      expect(e.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    });
    await expect(svc.assertAllowed('course-b')).resolves.toBeUndefined();
  });

  it('窗口滑出后恢复配额（fake timers）', async () => {
    jest.useFakeTimers();
    try {
      const svc = create();
      for (let i = 0; i < 10; i++) await svc.assertAllowed('course-a');
      await expect(svc.assertAllowed('course-a')).rejects.toThrow(
        HttpException,
      );
      jest.advanceTimersByTime(61_000);
      await expect(svc.assertAllowed('course-a')).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('直播间槽位独立：不与学员个人对话共享配额', async () => {
    const svc = create();
    for (let i = 0; i < 10; i++) await svc.assertAllowed('course-a');
    await expect(svc.assertAllowed('course-a')).rejects.toThrow(HttpException);
    // The Live Room keeps its own bucket, so the exhausted 1:1 quota does not
    // stop the room.
    for (let i = 0; i < 30; i++) {
      await expect(
        svc.assertAllowed('course-a', 'study-group'),
      ).resolves.toBeUndefined();
    }
    await expect(svc.assertAllowed('course-a', 'study-group')).rejects.toThrow(
      HttpException,
    );
  });

  it('直播间配额可由 AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE 覆盖', async () => {
    const previous = process.env.AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE;
    process.env.AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE = '2';
    try {
      const svc = create();
      await svc.assertAllowed('course-a', 'study-group');
      await svc.assertAllowed('course-a', 'study-group');
      await expect(
        svc.assertAllowed('course-a', 'study-group'),
      ).rejects.toThrow(HttpException);
      // An invalid value keeps the default, never disables the gate.
      process.env.AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE = 'not-a-number';
      const fallback = create();
      for (let i = 0; i < 30; i++)
        await fallback.assertAllowed('course-b', 'study-group');
      await expect(
        fallback.assertAllowed('course-b', 'study-group'),
      ).rejects.toThrow(HttpException);
    } finally {
      if (previous === undefined) {
        delete process.env.AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE;
      } else {
        process.env.AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE = previous;
      }
    }
  });

  it('被拒绝的请求不计数：配额只算放行的次数', async () => {
    const store = new MemoryRateLimitStore();
    expect(await store.tryHit('k', 1, 60_000)).toBe(true);
    expect(await store.tryHit('k', 1, 60_000)).toBe(false);
    expect(await store.tryHit('k', 2, 60_000)).toBe(true);
  });

  it('后台测试（admin-test）与学员个人对话分开计数（QA A2）', async () => {
    const svc = create();
    for (let i = 0; i < 30; i++) {
      await expect(
        svc.assertAllowed('course-a', 'admin-test'),
      ).resolves.toBeUndefined();
    }
    await expect(svc.assertAllowed('course-a', 'admin-test')).rejects.toThrow(
      HttpException,
    );
    // 后台测试打满不影响学员个人对话的 10 次额度
    for (let i = 0; i < 10; i++) {
      await expect(svc.assertAllowed('course-a')).resolves.toBeUndefined();
    }
  });
});
