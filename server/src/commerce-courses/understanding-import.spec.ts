import { CourseAuthoringService } from './course-authoring.service';
import { draftRevision } from './draft-revision';
import { readSheetTable } from './sheet-table';
import type { CommerceCourseConfig } from './commerce.config';

const config: CommerceCourseConfig = {
  maxImageBytes: 20 * 1024 * 1024,
  maxVideoBytes: 500 * 1024 * 1024,
  maxAudioBytes: 50 * 1024 * 1024,
  maxPdfBytes: 50 * 1024 * 1024,
  maxModelBytes: 25 * 1024 * 1024,
  maxPackageBytes: 1024 * 1024 * 1024,
  chunkSizeBytes: 5 * 1024 * 1024,
  uploadSessionTtlMs: 3600_000,
  storageDriver: 'local',
  localStorageDir: '/tmp/test-courses',
  s3Bucket: null,
  s3Prefix: '',
  s3Region: null,
} as unknown as CommerceCourseConfig;

function makeTxMock(options?: {
  defaultContentLanguage?: string;
  learningLanguages?: string[];
  lessons?: Array<{
    id: string;
    code: string;
    sortOrder: number;
    applicationTests: Array<{
      id: string;
      language: string;
      code: string;
      enabled: boolean;
      questions?: Array<{ id: string; question: string; referenceAnswer: string }>;
    }>;
  }>;
}) {
  const createdKnowledge: Array<Record<string, unknown>> = [];
  const createdApps: Array<Record<string, unknown>> = [];
  const updatedApps: Array<Record<string, unknown>> = [];
  const createdExhibits: Array<Record<string, unknown>> = [];
  let exhibitSeq = 1;

  const tx = {
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('');
      if (sql.includes('CourseCodeCounter')) {
        return Promise.resolve([{ n: exhibitSeq++ }]);
      }
      return Promise.resolve([{
        id: 'course-1',
        revision: 1,
        revisionBy: null,
        defaultContentLanguage: options?.defaultContentLanguage ?? 'en-GB',
      }]);
    }),
    $executeRaw: jest.fn().mockResolvedValue(1),
    commerceCourse: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        code: 'C001',
        defaultContentLanguage: options?.defaultContentLanguage ?? 'en-GB',
        learningLanguages: options?.learningLanguages ?? ['en-GB', 'zh-CN'],
      }),
      findUnique: jest.fn().mockResolvedValue({
        id: 'course-1',
        code: 'C001',
        defaultContentLanguage: options?.defaultContentLanguage ?? 'en-GB',
        learningLanguages: options?.learningLanguages ?? ['en-GB', 'zh-CN'],
        liveVersionId: null,
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    lesson: {
      findMany: jest.fn().mockResolvedValue(
        (
          options?.lessons ?? [
            { id: 'l1', code: 'L001', sortOrder: 1, applicationTests: [] },
            { id: 'l2', code: 'L002', sortOrder: 2, applicationTests: [] },
          ]
        ).map((lesson) => ({ course: { code: 'C001' }, ...lesson })),
      ),
      findFirst: jest.fn().mockResolvedValue({
        id: 'l1',
        code: 'L001',
        sortOrder: 1,
        localizations: [],
        learningPoints: [],
        exhibits: [],
        triggers: [],
      }),
    },
    courseMediaAsset: {
      findFirst: jest.fn().mockResolvedValue({ id: 'asset-img-1' }),
    },
    exhibit: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        createdExhibits.push(data);
        return Promise.resolve({ id: 'exhibit-1', ...data });
      }),
    },
    recommendedReading: {
      groupBy: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve(data)),
    },
    knowledgeQuestion: {
      count: jest.fn(() => Promise.resolve(createdKnowledge.length)),
      findMany: jest.fn(() =>
        Promise.resolve(createdKnowledge.map((row) => ({ code: row.code }))),
      ),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        createdKnowledge.push(data);
        return Promise.resolve(data);
      }),
    },
    applicationTest: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(() =>
        Promise.resolve(createdApps.map((row) => ({ code: row.code }))),
      ),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        createdApps.push(data);
        return Promise.resolve(data);
      }),
      update: jest.fn((args: Record<string, unknown>) => {
        updatedApps.push(args);
        return Promise.resolve(args);
      }),
    },
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
    commerceCourse: tx.commerceCourse,
    lesson: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'l1',
          code: 'L001',
          sortOrder: 1,
          localizations: [
            { language: 'en-GB', title: 'Workplace Communication' },
            { language: 'zh-CN', title: '职场沟通' },
          ],
        },
        {
          id: 'l2',
          code: 'L002',
          sortOrder: 2,
          localizations: [{ language: 'en-GB', title: 'Conflict, Notes' }],
        },
      ]),
    },
  };

  return {
    prisma,
    tx,
    createdKnowledge,
    createdApps,
    updatedApps,
    createdExhibits,
  };
}

describe('spreadsheet import draft revisions', () => {
  const csv = (text: string) => ({
    originalname: 'import.csv',
    buffer: Buffer.from(text),
  });
  const readingHeader = 'Lesson ID,Type,Title,Author,Why\n';
  const questionHeader = 'Lesson ID,Type,Question,Reference answer\n';

  it.each(['', 'L001,,,,'])(
    'keeps the current revision on a zero-lesson course for template row "%s"',
    async (row) => {
      const { prisma, tx } = makeTxMock({
        lessons: [],
        learningLanguages: ['en-GB'],
      });
      const service = new CourseAuthoringService(
        prisma as never,
        {} as never,
        config,
      );
      const confirmed = jest.fn();
      const revision = draftRevision('editor', 1, confirmed);
      await expect(
        service.importReadings('course-1', csv(readingHeader + row), revision),
      ).resolves.toEqual({ rowsRead: 0, added: 0, byLesson: [], errors: [] });
      await expect(
        service.importUnderstanding(
          'course-1',
          'en-GB',
          csv(questionHeader + row),
          undefined,
          revision,
        ),
      ).resolves.toEqual({ added: 0, byLesson: {}, errors: [] });
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(tx.commerceCourse.update).not.toHaveBeenCalled();
      expect(confirmed.mock.calls).toEqual([[1], [1]]);
    },
  );

  it('returns row errors and filters other lessons without marking a draft', async () => {
    const { prisma, tx } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const readings = await service.importReadings(
      'course-1',
      csv(readingHeader + 'L001,Podcast,A,B,C'),
    );
    expect(readings).toMatchObject({
      rowsRead: 1,
      added: 0,
      errors: [{ row: 2 }],
    });
    const questions = await service.importUnderstanding(
      'course-1',
      'en-GB',
      csv(questionHeader + 'L001,Knowledge,Q,\nL002,Knowledge,Q,A'),
      'l1',
    );
    expect(questions).toMatchObject({
      added: 0,
      errors: [{ row: 2, message: 'Reference answer is empty' }],
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
    expect(tx.knowledgeQuestion.create).not.toHaveBeenCalled();
    expect(tx.recommendedReading.create).not.toHaveBeenCalled();
  });

  it('checks stale revisions, missing courses and disabled languages even on empty templates', async () => {
    const { prisma, tx } = makeTxMock({ learningLanguages: ['en-GB'] });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const confirmed = jest.fn();
    await expect(
      service.importReadings(
        'course-1',
        csv(readingHeader),
        draftRevision('editor', 0, confirmed),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'COURSE_STALE' },
    });
    await expect(
      service.importUnderstanding(
        'course-1',
        'zh-CN',
        csv(questionHeader),
        undefined,
        draftRevision('editor', 1, confirmed),
      ),
    ).rejects.toMatchObject({
      response: { code: 'UNDERSTANDING_LANGUAGE_NOT_AVAILABLE' },
    });
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(
      service.importUnderstanding(
        'missing',
        'en-GB',
        csv(questionHeader),
        undefined,
        draftRevision('editor', 1, confirmed),
      ),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'COURSE_NOT_FOUND' },
    });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it.each(['readings', 'questions'])(
    'advances once for a mixed %s import with multiple accepted rows',
    async (kind) => {
      const { prisma, tx } = makeTxMock();
      const service = new CourseAuthoringService(
        prisma as never,
        {} as never,
        config,
      );
      const confirmed = jest.fn();
      const revision = draftRevision('editor', 1, confirmed);
      const result =
        kind === 'readings'
          ? await service.importReadings(
              'course-1',
              csv(
                readingHeader +
                  'L001,Book,A,B,C\nL002,Other,D,E,F\nL002,Podcast,G,H,I',
              ),
              revision,
            )
          : await service.importUnderstanding(
              'course-1',
              'en-GB',
              csv(
                questionHeader +
                  'L001,Knowledge,Q,A\nL002,Knowledge,Q,A\nL002,Knowledge,Q,',
              ),
              undefined,
              revision,
            );
      expect(result).toMatchObject({ added: 2, errors: [{ row: 4 }] });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.commerceCourse.update).toHaveBeenCalledTimes(1);
      expect(confirmed.mock.calls).toEqual([[2]]);
    },
  );

  it('does not confirm a revision when an insert fails', async () => {
    const { prisma, tx } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const confirmed = jest.fn();
    tx.recommendedReading.create.mockRejectedValueOnce(
      new Error('insert failed'),
    );
    await expect(
      service.importReadings(
        'course-1',
        csv(readingHeader + 'L001,Book,A,B,C'),
        draftRevision('editor', 1, confirmed),
      ),
    ).rejects.toThrow('insert failed');
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
  });
});

describe('CourseAuthoringService spreadsheet identity checks', () => {
  it('rejects a reused Lesson ID from another course without touching draft metadata', async () => {
    const { prisma, tx } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const result = await service.importReadings('course-1', {
      originalname: 'readings.csv',
      buffer: Buffer.from(
        [
          'Course ID,Lesson ID,Type,Title,Author,Why',
          'C001,L001,Book,One,Ann,Intro',
          '',
          'W001,L001,Book,Two,Bob,Intro',
        ].join('\n'),
      ),
    });
    expect(result).toEqual({
      rowsRead: 2,
      added: 0,
      byLesson: [],
      errors: [
        { row: 4, message: 'Row 4 · Course ID W001 does not match C001' },
      ],
    });
    expect(tx.recommendedReading.create).not.toHaveBeenCalled();
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });

  it('accepts a Lesson-only import, retaining ordinary row errors and successful rows', async () => {
    const { prisma, tx } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const result = await service.importReadings('course-1', {
      originalname: 'readings.csv',
      buffer: Buffer.from(
        [
          'Lesson,Type,Title,Author,Why',
          'Lesson 2,Paper,One,Ann,Intro',
          '',
          'Lesson 1,Podcast,Two,Bob,Intro',
        ].join('\n'),
      ),
    });
    expect(result).toEqual({
      rowsRead: 2,
      added: 1,
      byLesson: [{ lessonCode: 'L002', added: 1 }],
      errors: [
        {
          row: 4,
          message: 'Row 4 · Type must be Book, Article, Paper or Other',
        },
      ],
    });
    expect(tx.recommendedReading.create).toHaveBeenCalledTimes(1);
    expect(tx.recommendedReading.create.mock.calls[0][0]).toMatchObject({
      data: { lessonId: 'l2', type: 'PAPER', title: 'One' },
    });
  });
});

describe('CourseAuthoringService.saveApplicationTest', () => {
  it('converts the first legacy question once, clears old defaults and rejects stale editors', async () => {
    const { prisma, tx, updatedApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const old = {
      id: 'db-row',
      scenario: 'Same',
      referenceAnswer: 'Answer',
      assessmentCriteria: 'Old',
      enabled: true,
      questions: null,
    };
    const request = {
      enabled: true,
      gradingPolicy: 'per-question-v1' as const,
      expectedApplication: old,
      questions: [
        {
          id: 'legacy',
          question: 'Same',
          referenceAnswer: 'Answer',
          assessmentCriteria: null,
        },
        {
          id: 'q2',
          question: 'Same',
          referenceAnswer: 'Other',
          assessmentCriteria: 'Explain\nCheck',
        },
      ],
    };
    tx.applicationTest.findUnique.mockResolvedValue(old);
    await expect(
      service.saveApplicationTest('course-1', 'l1', {
        enabled: true,
        questions: [
          { ...request.questions[0], gradingPolicy: 'per-question-v1' },
        ],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.saveApplicationTest('course-1', 'l1', {
        ...request,
        enabled: false,
        questions: [],
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.saveApplicationTest('course-1', 'l1', {
        enabled: false,
        questions: [],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(updatedApps).toHaveLength(0);
    await service.saveApplicationTest('course-1', 'l1', request);
    const saved = {
      ...old,
      assessmentCriteria: null,
      questions: [
        {
          id: 'legacy',
          question: 'Same',
          referenceAnswer: 'Answer',
          gradingPolicy: 'per-question-v1',
        },
        { ...request.questions[1], gradingPolicy: 'per-question-v1' },
      ],
    };
    expect(updatedApps[0]).toEqual({
      where: { id: old.id },
      data: { ...saved, id: undefined },
    });
    tx.applicationTest.findUnique.mockResolvedValue(saved);
    await expect(
      service.saveApplicationTest('course-1', 'l1', request),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.saveApplicationTest('course-1', 'l1', {
        enabled: true,
        assessmentCriteria: 'Old',
      }),
    ).rejects.toMatchObject({ status: 409 });
    for (const assessmentCriteria of ['1.', 'a\n'.repeat(101), undefined]) {
      await expect(
        service.saveApplicationTest('course-1', 'l1', {
          ...request,
          expectedApplication: saved,
          questions: [{ ...request.questions[1], assessmentCriteria }],
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(updatedApps).toHaveLength(1);
    await service.saveApplicationTest('course-1', 'l1', {
      ...request,
      expectedApplication: saved,
      questions: [{ ...request.questions[1], assessmentCriteria: '   ' }],
    });
    expect(updatedApps[1].data).toEqual({
      enabled: true,
      scenario: 'Same',
      referenceAnswer: 'Other',
      assessmentCriteria: null,
      questions: [
        {
          id: 'q2',
          question: 'Same',
          referenceAnswer: 'Other',
          gradingPolicy: 'per-question-v1',
        },
      ],
    });
  });

  const body = {
    enabled: true,
    language: 'zh-CN',
    scenario: 'Question',
    referenceAnswer: 'Answer',
  };

  it('preserves multiline criteria and distinguishes clearing from an omitted field', async () => {
    const { prisma, tx, createdApps, updatedApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const save = (assessmentCriteria?: string | null) =>
      service.saveApplicationTest('course-1', 'l1', {
        ...body,
        assessmentCriteria,
      });
    const text = '说明变量\n\n  接受 $x^2$ 的等价表达';
    await save(text);
    expect(createdApps[0]).toMatchObject({
      ...body,
      assessmentCriteria: text,
    });
    tx.applicationTest.findUnique.mockResolvedValue({ id: 'a1' });
    await save('Updated');
    expect(updatedApps[0]).toMatchObject({
      where: { id: 'a1' },
      data: { assessmentCriteria: 'Updated' },
    });
    await save();
    expect(updatedApps[1].data).not.toHaveProperty('assessmentCriteria');
    for (const blank of ['', '  \n', null]) {
      await save(blank);
      expect(updatedApps.at(-1)?.data).toMatchObject({
        assessmentCriteria: null,
      });
    }
  });

  it('rejects a legacy single-question update of a multi-question test', async () => {
    const { prisma, tx, updatedApps } = makeTxMock();
    tx.applicationTest.findUnique.mockResolvedValue({ id: 'a1', questions: [
      { id: 'one', question: 'Same', referenceAnswer: 'First' },
      { id: 'two', question: 'Same', referenceAnswer: 'Second' },
    ] });
    const service = new CourseAuthoringService(prisma as never, {} as never, config);
    await expect(service.saveApplicationTest('course-1', 'l1', body)).rejects.toMatchObject({ status: 409 });
    expect(updatedApps).toHaveLength(0);
    await service.saveApplicationTest('course-1', 'l1', { ...body, questions: [
      { id: 'one', question: 'Same', referenceAnswer: 'First' },
      { id: 'two', question: 'Same', referenceAnswer: 'Second' },
    ] });
    expect(updatedApps[0].data).toMatchObject({ questions: [
      { id: 'one', referenceAnswer: 'First' }, { id: 'two', referenceAnswer: 'Second' },
    ] });
  });

  it('distinguishes an older editor from an explicit return to inheritance', async () => {
    const { prisma, tx, updatedApps } = makeTxMock();
    const row = { id: 'stable', question: 'Q', referenceAnswer: 'A' };
    tx.applicationTest.findUnique.mockResolvedValue({
      id: 'test',
      questions: [{ ...row, assessmentCriteria: 'Original' }],
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const save = (assessmentCriteria?: string | null) =>
      service.saveApplicationTest('course-1', 'l1', {
        ...body,
        questions: [{ ...row, assessmentCriteria }],
      });
    await save();
    await save(null);
    await expect(save('  ')).rejects.toMatchObject({ status: 400 });
    expect(updatedApps[0].data).toMatchObject({
      questions: [{ ...row, assessmentCriteria: 'Original' }],
    });
    expect((updatedApps[1].data as { questions: unknown[] }).questions).toEqual(
      [row],
    );
  });

  it('rejects invalid question IDs even when disabling the test', async () => {
    const { prisma, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(prisma as never, {} as never, config);
    for (const id of ['', ' padded', 'padded ', 'x'.repeat(101)]) {
      await expect(service.saveApplicationTest('course-1', 'l1', {
        enabled: false, language: 'en-GB', questions: [{ id, question: 'Q', referenceAnswer: 'A' }],
      })).rejects.toMatchObject({ status: 400 });
    }
    expect(createdApps).toHaveLength(0);
  });

  it('rejects non-text criteria before writing the test', async () => {
    const { prisma, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    await expect(
      service.saveApplicationTest('course-1', 'l1', {
        ...body,
        assessmentCriteria: [] as never,
      }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(createdApps).toHaveLength(0);
  });
});

describe('CourseAuthoringService understanding template & import (BUG-0396)', () => {
  it('downloads a UTF-8 BOM CSV with one marking column and one row per active lesson', async () => {
    const { prisma } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    const csv = await service.downloadUnderstandingTemplate('course-1');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe(
      'Course ID,Lesson ID,Type,Question,Reference answer,Marking criteria,Question ID,Question order',
    );
    expect(lines[1]).toBe('C001,L001,,,,,,');
    expect(lines[2]).toBe('C001,L002,,,,,,');

    const table = readSheetTable(Buffer.from(csv, 'utf8'));
    expect(table.headers).toEqual([
      'Course ID',
      'Lesson ID',
      'Type',
      'Question',
      'Reference answer',
      'Marking criteria',
      'Question ID',
      'Question order',
    ]);
    expect(table.rows).toHaveLength(2);
  });

  it('round-trips saved question IDs, order and multiline criteria only in the original language', async () => {
    const test = {
      id: 'test',
      code: 'A001',
      language: 'en-GB',
      enabled: true,
      assessmentCriteria: 'Shared',
      questions: [
        {
          id: 'b',
          question: 'Same',
          referenceAnswer: '30%',
          assessmentCriteria: 'Count three\nDivide by ten',
        },
        { id: 'a', question: 'Same', referenceAnswer: '70%' },
      ],
    };
    const lesson = {
      id: 'l1',
      code: 'L001',
      course: { code: 'C001' },
      sortOrder: 1,
      applicationTests: [test],
    };
    const { prisma, updatedApps, createdApps } = makeTxMock({
      lessons: [lesson],
    });
    Object.assign(prisma.lesson, {
      findFirstOrThrow: jest.fn().mockResolvedValue(lesson),
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const file = {
      originalname: 'saved.xlsx',
      buffer: await service.downloadApplicationQuestions(
        'course-1',
        'l1',
        'en-GB',
      ),
    };
    const exported = readSheetTable(file.buffer);
    expect(exported.headers).toEqual([
      'Course ID',
      'Lesson ID',
      'Type',
      'Question',
      'Reference answer',
      'Marking criteria',
      'Question ID',
      'Question order',
      'Content language',
    ]);
    expect(exported.rows.map((row) => row['Marking criteria'])).toEqual([
      'Count three\nDivide by ten',
      'Shared',
    ]);
    expect(
      (await service.importUnderstanding('course-1', 'zh-CN', file)).errors,
    ).toHaveLength(2);
    expect(createdApps).toHaveLength(0);
    expect(
      (await service.importUnderstanding('course-1', 'en-GB', file)).errors,
    ).toEqual([]);
    expect(updatedApps).toEqual([
      {
        where: { id: 'test' },
        data: {
          scenario: 'Same',
          referenceAnswer: '30%',
          enabled: true,
          assessmentCriteria: null,
          questions: [
            { ...test.questions[0], gradingPolicy: 'per-question-v1' },
            {
              ...test.questions[1],
              gradingPolicy: 'per-question-v1',
              assessmentCriteria: 'Shared',
            },
          ],
        },
      },
    ]);
  });

  it('round-trips authored whitespace, literal formulas and Unicode in both sheet formats', async () => {
    const original = {
      id: 'q1',
      question: '  Compare "A", B and α\n$x^2$  ',
      referenceAnswer: '=1/2\n  $\\frac{1}{2}$\n',
      assessmentCriteria: '  Compare α, β\n  Explain ≥ and ≤ ',
    };
    const test = {
      id: 'test',
      code: 'A001',
      language: 'en-GB',
      enabled: true,
      questions: [original],
    };
    const lesson = {
      id: 'l1',
      code: 'L001',
      course: { code: 'C001' },
      sortOrder: 1,
      applicationTests: [test],
    };
    const { prisma, updatedApps } = makeTxMock({ lessons: [lesson] });
    Object.assign(prisma.lesson, {
      findFirstOrThrow: jest.fn().mockResolvedValue(lesson),
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const xlsx = await service.downloadApplicationQuestions(
      'course-1',
      'l1',
      'en-GB',
    );
    const { headers, rows } = readSheetTable(xlsx);
    const csv = [
      headers.join(','),
      headers
        .map((key) => '"' + String(rows[0][key]).replace(/"/g, '""') + '"')
        .join(','),
    ].join('\r\n');
    for (const file of [
      { originalname: 'saved.xlsx', buffer: xlsx },
      { originalname: 'saved.csv', buffer: Buffer.from(csv) },
    ]) {
      const result = await service.importUnderstanding(
        'course-1',
        'en-GB',
        file,
      );
      expect(result.errors).toEqual([]);
      expect(updatedApps.at(-1)?.data).toMatchObject({ questions: [original] });
    }
    expect(updatedApps).toHaveLength(2);
  });

  it('validates criteria for every row before writing any part of a multi-question test', async () => {
    const { prisma, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const header =
      'Course ID,Lesson ID,Type,Question,Reference answer,Assessment criteria,Question ID,Question order,Question criteria,Use default';
    const upload = (shared: string) =>
      service.importUnderstanding('course-1', 'en-GB', {
        originalname: 'questions.csv',
        buffer: Buffer.from(
          [
            header,
            'C001,L001,Application,Same,30%,Common,b,2,Three,No',
            'C001,L001,Application,Same,70%,' + shared + ',a,1,,Yes',
          ].join('\n'),
        ),
      });
    expect((await upload('Other')).errors).toMatchObject([{ row: 3 }]);
    expect(createdApps).toHaveLength(0);
    expect((await upload('Common')).added).toBe(2);
    expect(createdApps[0].questions).toEqual([
      {
        id: 'a',
        question: 'Same',
        referenceAnswer: '70%',
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: 'Common',
      },
      {
        id: 'b',
        question: 'Same',
        referenceAnswer: '30%',
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: 'Three',
      },
    ]);
  });

  it('keeps numeric-looking question tokens, literal fractions and multiline marking text in CSV', async () => {
    const { prisma, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const data = [
      'Lesson ID,Type,Question,Reference answer,Question ID,Marking criteria',
      'L001,Application,Half,1/2,001,"  Explain\n  Justify "',
    ];
    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'literal.csv',
      buffer: Buffer.from(data.join('\n')),
    });
    expect(result.errors).toEqual([]);
    expect(createdApps[0]).toMatchObject({
      questions: [
        {
          id: '001',
          referenceAnswer: '1/2',
          assessmentCriteria: '  Explain\n  Justify ',
        },
      ],
    });
  });

  it('keeps prior effective criteria by ID for omitted columns but clears explicit blanks when reordering', async () => {
    const test = {
      id: 'test',
      code: 'A001',
      language: 'en-GB',
      enabled: true,
      assessmentCriteria: 'Shared',
      questions: [
        {
          id: 'a',
          question: 'Same',
          referenceAnswer: 'A',
          assessmentCriteria: 'Specific',
        },
        { id: 'b', question: 'Same', referenceAnswer: 'B' },
      ],
    };
    const { prisma, updatedApps } = makeTxMock({
      lessons: [
        { id: 'l1', code: 'L001', sortOrder: 1, applicationTests: [test] },
      ],
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const upload = (data: string) =>
      service.importUnderstanding('course-1', 'en-GB', {
        originalname: 'test.csv',
        buffer: Buffer.from(data),
      });
    const header =
      'Lesson ID,Type,Question,Reference answer,Question ID,Question order';
    const first = 'L001,Application,Same,B,b,1';
    const second = 'L001,Application,Same,A,a,2';
    expect((await upload([header, first, second].join('\n'))).added).toBe(2);
    expect(updatedApps[0].data).toMatchObject({
      assessmentCriteria: null,
      questions: [
        { id: 'b', assessmentCriteria: 'Shared' },
        { id: 'a', assessmentCriteria: 'Specific' },
      ],
    });
    expect(
      (
        await upload(
          [header + ',Marking criteria', first + ', ', second + ','].join('\n'),
        )
      ).added,
    ).toBe(2);
    expect(updatedApps[1].data).toEqual({
      enabled: true,
      scenario: 'Same',
      referenceAnswer: 'B',
      assessmentCriteria: null,
      questions: [
        {
          id: 'b',
          question: 'Same',
          referenceAnswer: 'B',
          gradingPolicy: 'per-question-v1',
        },
        {
          id: 'a',
          question: 'Same',
          referenceAnswer: 'A',
          gradingPolicy: 'per-question-v1',
        },
      ],
    });
    for (const body of [
      [first],
      [first, second.replace(',a,', ',x,')],
      [first, second.replace(',a,', ',,')],
    ]) {
      expect((await upload([header, ...body].join('\n'))).added).toBe(0);
    }
    expect(updatedApps).toHaveLength(2);
  });

  it('distinguishes Chinese aliases and resolves old shared criteria even when only the last row has them', async () => {
    const { prisma, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const header = '课程编号,课时编号,类型,题目,参考答案,题目编号,题目顺序';
    const upload = (...rows: string[]) =>
      service.importUnderstanding('course-1', 'zh-CN', {
        originalname: 'test.csv',
        buffer: Buffer.from(rows.join('\n')),
      });
    expect(
      (
        await upload(
          header + ',评估准则,本题评分标准,使用默认标准',
          'C001,L001,应用测试,题甲,答案甲,q1,1,,,是',
          'C001,L001,应用测试,题乙,答案乙,q2,2,说明理由,说明假设,否',
        )
      ).added,
    ).toBe(2);
    expect(createdApps[0]).toMatchObject({
      language: 'zh-CN',
      assessmentCriteria: null,
      questions: [
        { id: 'q1', assessmentCriteria: '说明理由' },
        { id: 'q2', assessmentCriteria: '说明假设' },
      ],
    });
    expect(
      (
        await upload(
          header + ',评分标准',
          'C001,L002,应用测试,题丙,答案丙,,1,说明模型',
        )
      ).added,
    ).toBe(1);
    expect(createdApps[1].questions).toEqual([
      {
        id: expect.any(String) as string,
        question: '题丙',
        referenceAnswer: '答案丙',
        gradingPolicy: 'per-question-v1',
        assessmentCriteria: '说明模型',
      },
    ]);
  });

  it.each([
    '评分标准',
    'Marking criteria',
    'Assessment criteria',
    '本题评分标准',
    'Use default',
  ])(
    'rejects duplicate or mixed marking header %s before writing',
    async (column) => {
      const { prisma, createdApps } = makeTxMock();
      const service = new CourseAuthoringService(
        prisma as never,
        {} as never,
        config,
      );
      const result = await service.importUnderstanding('course-1', 'en-GB', {
        originalname: 'test.csv',
        buffer: Buffer.from(
          'Lesson ID,Type,Question,Reference answer,Marking criteria,' +
            column +
            '\nL001,Application,Q,A,One,Two',
        ),
      });
      expect(result.errors).toMatchObject([{ row: 1 }]);
      expect(createdApps).toHaveLength(0);
    },
  );

  it('rejects a foreign course before importing any application group', async () => {
    const { prisma, tx, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const header = (
      await service.downloadUnderstandingTemplate('course-1')
    ).split('\r\n')[0];
    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'test.csv',
      buffer: Buffer.from(
        [
          header,
          'C001,L001,Application,One,A,,a,1',
          'Wrong,L001,Application,Two,B,Text,b,2',
          'C001,L002,Application,Three,C,,,',
        ].join('\n'),
      ),
    });
    expect(result).toEqual({
      added: 0,
      byLesson: {},
      errors: [{ row: 3, message: 'Course ID Wrong does not match C001' }],
    });
    expect(createdApps).toHaveLength(0);
    expect(tx.commerceCourse.update).not.toHaveBeenCalled();
  });

  it.each([
    'C001,L001,Application,Two,B,-,b,2',
    'C001,L001,Application,Two,B,Text,a,2',
    'C001,L001,Application,Two,B,Text,b,1',
    'C001,L001,Application,Two,B,Text,b,',
    'C001,L001,Application,Two,,Text,b,2',
  ])(
    'refuses the entire invalid group while keeping a valid lesson (%s)',
    async (invalid) => {
      const { prisma, createdApps } = makeTxMock();
      const service = new CourseAuthoringService(
        prisma as never,
        {} as never,
        config,
      );
      const header = (
        await service.downloadUnderstandingTemplate('course-1')
      ).split('\r\n')[0];
      const result = await service.importUnderstanding('course-1', 'en-GB', {
        originalname: 'test.csv',
        buffer: Buffer.from(
          [
            header,
            'C001,L001,Application,One,A,,a,1',
            invalid,
            'C001,L002,Application,Three,C,,,',
          ].join('\n'),
        ),
      });
      expect(result.errors).toMatchObject([{ row: 3 }]);
      expect(result.byLesson).toEqual({ L002: 1 });
      expect(createdApps).toMatchObject([{ lessonId: 'l2' }]);
    },
  );

  it('round-trips the downloaded identifiers, 15 knowledge questions and one application without shifting fields', async () => {
    const { prisma, createdKnowledge, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const template = await service.downloadUnderstandingTemplate('course-1');
    const [header, row, untouched] = template.trimEnd().split('\r\n');
    const ids = row.replace(/,+$/, '');
    const questions = Array.from(
      { length: 15 },
      (_, i) =>
        `${ids},Knowledge,"Question ${i + 1}, part A","Answer ${i + 1}, part B"`,
    );
    const buffer = Buffer.from(
      [
        header,
        ...questions,
        `${ids},Application,Scenario,Model answer,"Model\nCheck"`,
        untouched,
      ].join('\r\n'),
    );
    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'understanding-template.csv',
      buffer,
    });
    expect(result).toEqual({ added: 16, byLesson: { L001: 16 }, errors: [] });
    expect(createdKnowledge).toHaveLength(15);
    createdKnowledge.forEach((entry, i) => {
      expect(entry).toMatchObject({
        lessonId: 'l1',
        sortOrder: i,
        question: `Question ${i + 1}, part A`,
        referenceAnswer: `Answer ${i + 1}, part B`,
      });
    });
    expect(createdApps).toHaveLength(1);
    expect(createdApps[0]).toMatchObject({
      lessonId: 'l1',
      scenario: 'Scenario',
      referenceAnswer: 'Model answer',
      assessmentCriteria: null,
      questions: [
        {
          gradingPolicy: 'per-question-v1',
          assessmentCriteria: 'Model\nCheck',
        },
      ],
    });
  });

  it('imports filled rows from the template, skips untouched blank rows, and accepts case/Chinese Type aliases', async () => {
    const { prisma, createdKnowledge, createdApps } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    const csv = [
      '\uFEFFCourse ID,Lesson ID,Lesson title,Type,Question,Reference answer',
      'C001,l001,Workplace Communication,knowledge,What is active listening?,Focusing fully on the speaker',
      'C001,L001,Workplace Communication,知识测试,什么是结构化表达？,结论先行，分点论述',
      'C001,L001,Workplace Communication,应用测试,向上汇报场景,先说结论再给数据支撑',
      'C001,L002,Conflict,,,',
    ].join('\r\n');

    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'understanding-template.csv',
      buffer: Buffer.from(csv, 'utf8'),
    });

    expect(result.errors).toEqual([]);
    expect(result.added).toBe(3);
    expect(result.byLesson).toEqual({ L001: 3 });
    expect(createdKnowledge).toHaveLength(2);
    expect(createdApps).toHaveLength(1);
  });

  it('accepts header-only templates without reporting wrong template error', async () => {
    const { prisma } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'empty.csv',
      buffer: Buffer.from(
        '\uFEFFCourse ID,Lesson ID,Lesson title,Type,Question,Reference answer\r\n',
        'utf8',
      ),
    });

    expect(result).toEqual({ added: 0, byLesson: {}, errors: [] });
  });

  it('re-enables a disabled ApplicationTest row instead of throwing a unique constraint error', async () => {
    const { prisma, updatedApps, createdApps } = makeTxMock({
      lessons: [
        {
          id: 'l1',
          code: 'L001',
          sortOrder: 1,
          applicationTests: [
            { id: 'app-1', language: 'en-GB', code: 'A-0101', enabled: false },
          ],
        },
      ],
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    const csv = [
      'Course ID,Lesson ID,Lesson title,Type,Question,Reference answer',
      'C001,L001,Lesson 1,Application,New scenario,New answer',
    ].join('\n');

    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'template.csv',
      buffer: Buffer.from(csv, 'utf8'),
    });

    expect(result.errors).toEqual([]);
    expect(result.added).toBe(1);
    expect(createdApps).toHaveLength(0);
    expect(updatedApps).toEqual([
      {
        where: { id: 'app-1' },
        data: {
          scenario: 'New scenario',
          assessmentCriteria: null,
          referenceAnswer: 'New answer',
          questions: [
            {
              id: 'legacy',
              question: 'New scenario',
              referenceAnswer: 'New answer',
              gradingPolicy: 'per-question-v1',
            },
          ],
          enabled: true,
        },
      },
    ]);
  });

  it('rejects a legacy import over a disabled multi-question test', async () => {
    const { prisma, updatedApps, createdApps } = makeTxMock({
      lessons: [
        {
          id: 'l1',
          code: 'L001',
          sortOrder: 1,
          applicationTests: [
            {
              id: 'app',
              language: 'en-GB',
              code: 'A-0101',
              enabled: false,
              questions: [
                { id: 'one', question: 'One', referenceAnswer: 'A' },
                { id: 'two', question: 'Two', referenceAnswer: 'B' },
              ],
            },
          ],
        },
      ],
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'legacy.csv',
      buffer: Buffer.from(
        'Lesson ID,Type,Question,Reference answer\nL001,Application,Replacement,Answer',
      ),
    });
    expect(result.added).toBe(0);
    expect(result.errors).toEqual([
      { row: 2, message: 'L001 already has an Application Test' },
    ]);
    expect(updatedApps).toHaveLength(0);
    expect(createdApps).toHaveLength(0);
  });

  it('replaces the stored question when a legacy import re-enables a single JSON question', async () => {
    const { prisma, updatedApps } = makeTxMock({
      lessons: [
        {
          id: 'l1',
          code: 'L001',
          sortOrder: 1,
          applicationTests: [
            {
              id: 'app',
              language: 'en-GB',
              code: 'A-0101',
              enabled: false,
              questions: [
                { id: 'old', question: 'Old', referenceAnswer: 'Old answer' },
              ],
            },
          ],
        },
      ],
    });
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const result = await service.importUnderstanding('course-1', 'en-GB', {
      originalname: 'legacy.csv',
      buffer: Buffer.from(
        'Lesson ID,Type,Question,Reference answer\nL001,Application,Replacement,Answer',
      ),
    });
    expect(result.errors).toEqual([]);
    expect(updatedApps[0].data).toMatchObject({
      enabled: true,
      questions: [
        {
          id: 'old',
          question: 'Replacement',
          referenceAnswer: 'Answer',
          gradingPolicy: 'per-question-v1',
        },
      ],
    });
  });

  it('imports explicit Chinese Knowledge and Application rows without modifying the English application', async () => {
    const { prisma, createdKnowledge, createdApps, updatedApps, tx } =
      makeTxMock({
        lessons: [
          {
            id: 'l1',
            code: 'L001',
            sortOrder: 1,
            applicationTests: [
              {
                id: 'app-en',
                language: 'en-GB',
                code: 'A-0101',
                enabled: true,
              },
            ],
          },
        ],
      });
    const authoring = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const file = {
      originalname: 'zh.csv',
      buffer: Buffer.from(
        [
          'Course ID,Lesson ID,Type,Question,Reference answer',
          'C001,L001,Knowledge,什么是模型？,简化表示。',
          'C001,L001,Application,雨量建模,说明原因。',
          'C001,L001,Application,重复场景,不得覆盖。',
        ].join('\n'),
      ),
    };
    const result = await authoring.importUnderstanding(
      'course-1',
      'zh-CN',
      file,
      'l1',
    );

    expect(result.added).toBe(1);
    expect(result.errors).toEqual([
      { row: 4, message: 'L001 already has an Application Test' },
    ]);
    expect(tx.knowledgeQuestion.count).toHaveBeenCalledWith({
      where: { lessonId: 'l1', language: 'zh-CN' },
    });
    expect(createdKnowledge).toMatchObject([
      { language: 'zh-CN', sortOrder: 0 },
    ]);
    expect(createdApps).toHaveLength(0);
    const valid = await authoring.importUnderstanding(
      'course-1',
      'zh-CN',
      {
        ...file,
        buffer: Buffer.from(
          'Lesson ID,Type,Question,Reference answer\nL001,Application,雨量建模,先说结论',
        ),
      },
      'l1',
    );
    expect(valid.added).toBe(1);
    expect(createdApps).toMatchObject([
      { language: 'zh-CN', scenario: '雨量建模' },
    ]);
    expect(updatedApps).toEqual([]);
  });

  it('uses the course default for a legacy upload without a language', async () => {
    const { prisma, createdKnowledge } = makeTxMock({
      defaultContentLanguage: 'zh-CN',
    });
    const authoring = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const result = await authoring.importUnderstanding('course-1', undefined, {
      originalname: 'legacy.csv',
      buffer: Buffer.from(
        'Lesson ID,Type,Question,Reference answer\nL001,Knowledge,什么是模型？,简化表示。',
      ),
    });
    expect(result.added).toBe(1);
    expect(createdKnowledge).toMatchObject([{ language: 'zh-CN' }]);
  });

  it('refuses to append to an explicit language not enabled for study', async () => {
    const { prisma, createdKnowledge } = makeTxMock({
      learningLanguages: ['en-GB'],
    });
    const authoring = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    await expect(
      authoring.importUnderstanding('course-1', 'zh-CN', {
        originalname: 'zh.csv',
        buffer: Buffer.from(
          'Lesson ID,Type,Question,Reference answer\nL001,Knowledge,什么是模型？,简化表示。',
        ),
      }),
    ).rejects.toMatchObject({
      response: { code: 'UNDERSTANDING_LANGUAGE_NOT_AVAILABLE' },
    });
    expect(createdKnowledge).toEqual([]);
  });

  it.each([
    ['C001,L999,Lesson 1', 'L999'],
    ['E001,L001,Lesson 1', 'E001'],
    ['C001,L001,Lesson 2', 'Lesson 2'],
  ])(
    'checks all identifiers before writing even for a selected lesson (%s)',
    async (identity, problem) => {
      const { prisma, tx, createdKnowledge } = makeTxMock();
      const service = new CourseAuthoringService(
        prisma as never,
        {} as never,
        config,
      );
      const csv = [
        'Course ID,Lesson ID,Lesson,Type,Question,Reference answer',
        'C001,L001,Lesson 1,Knowledge,Q1,A1',
        'C001,L002,Lesson 2,Knowledge,Q2,A2',
        '',
        identity + ',Knowledge,Q3,A3',
      ].join('\n');

      const result = await service.importUnderstanding(
        'course-1',
        'en-GB',
        { originalname: 'template.csv', buffer: Buffer.from(csv, 'utf8') },
        'l1',
      );
      expect(result).toMatchObject({
        added: 0,
        byLesson: {},
        errors: [{ row: 5 }],
      });
      expect(result.errors[0].message).toContain(problem);
      expect(createdKnowledge).toEqual([]);
      expect(tx.commerceCourse.update).not.toHaveBeenCalled();
    },
  );

  it('selects a unique Lesson by position and still filters other valid lessons', async () => {
    const { prisma, createdKnowledge } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );
    const csv = [
      'Lesson,Type,Question,Reference answer',
      'Lesson 1,Knowledge,Q1,A1',
      'Lesson 2,Knowledge,Q2,A2',
    ].join('\n');
    const result = await service.importUnderstanding(
      'course-1',
      'en-GB',
      { originalname: 'template.csv', buffer: Buffer.from(csv) },
      'l2',
    );
    expect(result).toEqual({ added: 1, byLesson: { L002: 1 }, errors: [] });
    expect(createdKnowledge).toMatchObject([{ lessonId: 'l2', question: 'Q2' }]);
  });

  it('decodes GB18030/GBK CSV files saved by Chinese Windows Excel', () => {
    // GBK bytes for "测试" = B2 E2 CA D4
    const gbkCsv = Buffer.concat([
      Buffer.from(
        'Lesson ID,Type,Question,Reference answer\r\nL001,Knowledge,',
      ),
      Buffer.from([0xb2, 0xe2, 0xca, 0xd4]),
      Buffer.from(',ok\r\n'),
    ]);
    const table = readSheetTable(gbkCsv);
    expect(table.headers).toEqual([
      'Lesson ID',
      'Type',
      'Question',
      'Reference answer',
    ]);
    expect(table.rows[0].Question).toBe('测试');
  });
});

describe('CourseAuthoringService.createExhibit image thumbnail default (BUG-0400)', () => {
  it('defaults thumbnailAssetId to mediaAssetId for IMAGE exhibits when omitted', async () => {
    const { prisma, createdExhibits } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    await service.createExhibit('course-1', 'l1', {
      type: 'IMAGE',
      mediaAssetId: 'asset-img-1',
      localized: {},
    });

    expect(createdExhibits[0]).toMatchObject({
      type: 'IMAGE',
      mediaAssetId: 'asset-img-1',
      thumbnailAssetId: 'asset-img-1',
    });
  });

  it('keeps thumbnailAssetId null for VIDEO exhibits when omitted', async () => {
    const { prisma, createdExhibits } = makeTxMock();
    const service = new CourseAuthoringService(
      prisma as never,
      {} as never,
      config,
    );

    await service.createExhibit('course-1', 'l1', {
      type: 'VIDEO',
      mediaAssetId: 'asset-img-1',
      localized: {},
    });

    expect(createdExhibits[0]).toMatchObject({
      type: 'VIDEO',
      mediaAssetId: 'asset-img-1',
      thumbnailAssetId: null,
    });
  });
});
