import { CommerceCoursesService } from './commerce-courses.service';

function fixture(previous = '') {
  const tx = {
    commerceCourse: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ code: 'C004', learningLanguages: ['en-GB'] }),
      findUnique: jest.fn().mockResolvedValue({ liveVersionId: null }),
      update: jest.fn(),
    },
    courseLocalization: {
      findUnique: jest.fn().mockResolvedValue({ overview: previous }),
      upsert: jest.fn(),
    },
  };
  const prisma = {
    $transaction: (write: (client: typeof tx) => Promise<unknown>) => write(tx),
  };
  const service = new CommerceCoursesService(
    prisma as never,
    {} as never,
    {} as never,
  );
  jest.spyOn(service, 'detail').mockResolvedValue({} as never);
  return { service, tx, revision: () => Promise.resolve(() => undefined) };
}

describe('course information write contract', () => {
  it('accepts 1000 Unicode code points per locale without a legacy lookup', async () => {
    const { service, tx, revision } = fixture();
    const overview = 'a'.repeat(999) + '🌏';
    await service.updateInformation(
      'c',
      {
        localizations: {
          'en-GB': { overview },
          'zh-CN': { overview: '中'.repeat(1000) },
        },
      },
      null,
      revision,
    );
    expect(tx.courseLocalization.upsert).toHaveBeenCalledTimes(2);
    expect(tx.courseLocalization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { overview } }),
    );
    expect(tx.courseLocalization.findUnique).not.toHaveBeenCalled();
  });

  it.each(['single', 'bilingual'])(
    'rejects new overlong text before the %s write with field data',
    async (kind) => {
      const { service, tx, revision } = fixture();
      const patch = { overview: '🌏'.repeat(1001) };
      const write =
        kind === 'single'
          ? service.updateLocalization('c', 'zh-CN', patch, revision)
          : service.updateInformation(
              'c',
              { localizations: { 'zh-CN': patch } },
              null,
              revision,
            );
      await expect(write).rejects.toMatchObject({
        response: {
          code: 'COURSE_OVERVIEW_TOO_LONG',
          details: {
            field: 'localizations.zh-CN.overview',
            language: 'zh-CN',
            limit: 1000,
            actual: 1001,
            excess: 1,
          },
        },
      });
      expect(tx.courseLocalization.upsert).not.toHaveBeenCalled();
    },
  );

  it('allows an unchanged legacy value only on the exact same course and locale', async () => {
    const overview = 'a'.repeat(1024);
    const { service, tx, revision } = fixture(overview);
    await service.updateLocalization(
      'c',
      'en-GB',
      { title: 'new title', overview },
      revision,
    );
    expect(tx.courseLocalization.findUnique).toHaveBeenCalledWith({
      where: { courseId_language: { courseId: 'c', language: 'en-GB' } },
      select: { overview: true },
    });
    expect(tx.courseLocalization.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { title: 'new title', overview } }),
    );
    await expect(
      service.updateLocalization(
        'c',
        'en-GB',
        {
          overview: 'b'.repeat(1024),
        },
        revision,
      ),
    ).rejects.toMatchObject({ response: { code: 'COURSE_OVERVIEW_TOO_LONG' } });
  });
});
