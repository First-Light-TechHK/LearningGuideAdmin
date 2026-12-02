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
      trialSetting: {
        deleteMany: jest.fn().mockResolvedValue({}),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
          createdRows.push(data);
          return Promise.resolve(data);
        }),
      },
      commerceCourse: {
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
      trialSetting: {
        deleteMany: jest.fn().mockResolvedValue({}),
        create: jest.fn(),
      },
      commerceCourse: {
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
});
