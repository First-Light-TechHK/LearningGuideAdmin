import { ConflictException } from '@nestjs/common';
import { TrialService } from './trial.service';

function makeCourse() {
  return {
    id: 'course-1',
    trialEnabled: true,
    learningMode: 'VIDEO_AND_TEXT',
    learningLanguages: ['en-GB', 'zh-CN'],
    defaultContentLanguage: 'en-GB',
    lessons: [
      {
        id: 'l1',
        code: 'L001',
        sortOrder: 1,
        localizations: [
          {
            language: 'en-GB',
            title: 'Workplace Communication',
            videoAssetId: 'vid-en',
            videoDurationSeconds: 120,
          },
          {
            language: 'zh-CN',
            title: '职场沟通',
            videoAssetId: 'vid-zh',
            videoDurationSeconds: 400,
          },
        ],
        learningPoints: [
          { id: 'tp-en-1', language: 'en-GB', code: 'T1', title: 'EN Point 1' },
          { id: 'tp-zh-1', language: 'zh-CN', code: 'T1', title: '中文点 1' },
        ],
      },
    ],
    trialRows: [
      {
        lessonId: 'l1',
        videoCutoffSeconds: 60,
        textCutoffLearningPointId: 'tp-en-1',
        confirmedTextCutoffCode: 'T1',
        confirmedVideoAssetId: 'vid-en',
        videoCutoffByLanguage: null,
        textCutoffByLanguage: null,
        status: 'READY',
      },
    ],
  };
}

describe('TrialService bilingual cut-offs (BUG-0402)', () => {
  it('resolves stable codes to current IDs and requires reconfirmation for ambiguous codes', async () => {
    const course = makeCourse();
    Object.assign(course.trialRows[0], { cutoffs: { 'en-GB': { textLpCode: 'T1' }, 'zh-CN': { textLpCode: 'T1' } },
      textCutoffByLanguage: { 'en-GB': 'old-en', 'zh-CN': 'old-zh' } });
    const service = new TrialService({ commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) } } as never);
    expect((await service.get(course.id)).rows[0].textCutoffByLanguage).toEqual({ 'en-GB': 'tp-en-1', 'zh-CN': 'tp-zh-1' });
    course.lessons[0].learningPoints.push({ id: 'duplicate', language: 'en-GB', code: 'T1', title: 'Duplicate' });
    expect((await service.get(course.id)).rows[0].status).toBe('RE_CONFIRM');
  });
  it('returns defaultContentLanguage and hydrates default language entries in by-language maps', async () => {
    const course = makeCourse();
    const prisma = {
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) },
    };
    const service = new TrialService(prisma as never);

    const result = await service.get('course-1');
    expect(result.defaultContentLanguage).toBe('en-GB');
    expect(result.rows[0].videoCutoffByLanguage).toEqual({ 'en-GB': 60 });
    expect(result.rows[0].textCutoffByLanguage).toEqual({
      'en-GB': 'tp-en-1',
    });
  });

  it('validates each language cut-off against its own localization duration and stores canonical default cut-offs', async () => {
    const course = makeCourse();
    const createdRows: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: course.id }]),
      trialSetting: {
        deleteMany: jest.fn().mockResolvedValue({}),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          createdRows.push(data);
          return Promise.resolve(data);
        }),
      },
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue(course),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) },
      $transaction: jest.fn(
        async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
      ),
    };
    const service = new TrialService(prisma as never);

    // zh-CN cut-off (300s) exceeds en-GB duration (120s) but is valid within zh-CN duration (400s).
    await service.save('course-1', {
      enabled: true,
      rows: [
        {
          lessonId: 'l1',
          videoCutoffSeconds: 90,
          textCutoffLearningPointId: 'tp-en-1',
          videoCutoffByLanguage: { 'en-GB': 90, 'zh-CN': 300 },
          textCutoffByLanguage: { 'en-GB': 'tp-en-1', 'zh-CN': 'tp-zh-1' },
        },
      ],
    });

    expect(createdRows).toHaveLength(1);
    expect(createdRows[0]).toMatchObject({
      lessonId: 'l1',
      videoCutoffSeconds: 90,
      textCutoffLearningPointId: 'tp-en-1',
      videoCutoffByLanguage: { 'en-GB': 90, 'zh-CN': 300 },
      textCutoffByLanguage: { 'en-GB': 'tp-en-1', 'zh-CN': 'tp-zh-1' },
      confirmedTextCutoffCode: 'T1',
    });
  });

  it('rejects a language video cut-off exceeding that language video duration', async () => {
    const course = makeCourse();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: course.id }]),
      trialSetting: {
        deleteMany: jest.fn().mockResolvedValue({}),
        create: jest.fn(),
      },
      commerceCourse: {
        findUnique: jest.fn().mockResolvedValue(course),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) },
      $transaction: jest.fn(
        async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
      ),
    };
    const service = new TrialService(prisma as never);

    await expect(
      service.save('course-1', {
        enabled: true,
        rows: [
          {
            lessonId: 'l1',
            videoCutoffByLanguage: { 'en-GB': 90, 'zh-CN': 450 },
            textCutoffByLanguage: { 'en-GB': 'tp-en-1', 'zh-CN': 'tp-zh-1' },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('treats explicit null as authoritative over obsolete default scalars', async () => {
    const course = makeCourse();
    const saved = jest.fn();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: course.id }]),
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course), update: jest.fn() },
      trialSetting: { deleteMany: jest.fn(), create: saved },
    };
    const prisma = {
      commerceCourse: tx.commerceCourse,
      $transaction: (operation: (client: typeof tx) => Promise<unknown>) => operation(tx),
    };
    const service = new TrialService(prisma as never);
    await service.save(course.id, {
      enabled: true,
      rows: [{
        lessonId: 'l1',
        videoCutoffSeconds: 999,
        textCutoffLearningPointId: 'obsolete',
        videoCutoffByLanguage: { 'en-GB': null, 'zh-CN': 300 },
        textCutoffByLanguage: { 'en-GB': null, 'zh-CN': 'tp-zh-1' },
      }],
    });
    expect(saved).toHaveBeenCalledWith({ data: expect.objectContaining({
      videoCutoffSeconds: null,
      textCutoffLearningPointId: null,
      confirmedTextCutoffCode: null,
    }) });
  });

  it('rejects a text cutoff belonging to a different language', async () => {
    const course = makeCourse();
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: course.id }]),
      commerceCourse: { findUnique: jest.fn().mockResolvedValue(course), update: jest.fn() },
      trialSetting: { deleteMany: jest.fn(), create: jest.fn() },
    };
    const service = new TrialService({
      commerceCourse: tx.commerceCourse,
      $transaction: (operation: (client: typeof tx) => Promise<unknown>) => operation(tx),
    } as never);
    await expect(service.save(course.id, {
      enabled: true,
      rows: [{ lessonId: 'l1', textCutoffByLanguage: { 'zh-CN': 'tp-en-1' } }],
    })).rejects.toMatchObject({ response: { code: 'TRIAL_CUTOFF_INVALID' } });
    expect(tx.trialSetting.create).not.toHaveBeenCalled();
  });

  it('ignores conflicting persisted legacy defaults when the map explicitly clears them', async () => {
    const course = makeCourse();
    const row = course.trialRows[0];
    Object.assign(row, {
      videoCutoffSeconds: 999,
      textCutoffLearningPointId: 'obsolete',
      videoCutoffByLanguage: { 'en-GB': null, 'zh-CN': 300 },
      textCutoffByLanguage: { 'en-GB': null, 'zh-CN': 'tp-zh-1' },
    });
    const service = new TrialService({ commerceCourse: { findUnique: jest.fn().mockResolvedValue(course) } } as never);
    const actual = (await service.get(course.id)).rows[0];
    expect(actual).toMatchObject({
      status: 'READY',
      videoCutoffSeconds: null,
      textCutoffLearningPointId: null,
      textCutoffCode: null,
    });
  });
});
