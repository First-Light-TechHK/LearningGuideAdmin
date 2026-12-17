import { writeFile } from 'node:fs/promises';
import { AiConfigService } from '../../src/ai/ai-config.service';
import { OpenRouterProvider } from '../../src/ai/providers/openrouter.provider';
import { PrismaKnowledgeClient } from '../../src/ks/prisma-knowledge.client';
import { assertedMistake } from '../../src/ai/tutor/student-response.fixture';
import { run } from './run';
import { scenarios } from './scenarios';

jest.mock('node:fs/promises', () => ({
  ...jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises'),
  writeFile: jest.fn(),
}));
afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('preflights without generation, then carries the actual signed tutor state across simulated turns without network or storage', async () => {
  const scenario = scenarios[0];
  const claim = scenario.steps[0][0];
  const correction =
    'Two birds share two units equally. Each receives one unit.';
  const question =
    'How much food goes to the second bird when the pair split it equally, and why?';
  jest.spyOn(PrismaKnowledgeClient.prototype, 'getCourse').mockResolvedValue({
    id: 'c',
    title: 'Course',
    externalId: null,
    currentReleaseId: 'r',
    aiTestReleaseId: null,
    aiTutorOnline: true,
  });
  jest.spyOn(PrismaKnowledgeClient.prototype, 'getRelease').mockResolvedValue({
    id: 'r',
    courseId: 'c',
    versionTag: 'mock',
    pages: [{ title: 'Payoff', contentMd: correction }],
    socraticPackage: {
      version: 1,
      references: [],
      misunderstandings: [
        {
          id: 'share',
          name: scenario.card,
          description: 'For example "' + claim + '"',
          answerMd: correction,
          definitions: [],
          questions: [],
        },
      ],
    },
  });
  jest
    .spyOn(AiConfigService.prototype, 'availableModels')
    .mockReturnValue(['tutor', 'judge']);
  jest.spyOn(AiConfigService.prototype, 'resolveTutorRun').mockResolvedValue({
    runtime: {
      provider: 'openrouter',
      model: 'tutor',
      baseUrl: 'https://example.invalid',
      apiKey: '',
    },
    prompts: { systemPrompt: 'test', welcomeMsg: '' },
    dialoguePrompts: { basePrompt: 'test', modePrompt: 'test' },
  });
  const outputs = [
    JSON.stringify({
      kind: 'match',
      cardId: 'share',
      depth: 'low',
      evidence: claim,
      ...assertedMistake(claim),
    }),
    JSON.stringify({ question, source: 0, evidence: correction }),
    JSON.stringify({
      supported: true,
      answer: 'One unit.',
      evidence: correction,
    }),
    'It gets one unit because they split two.',
    JSON.stringify({ kind: 'correct', evidence: 'one unit' }),
    JSON.stringify({
      status: 'pass',
      reason: '第 2 轮已答对。',
      suggestion: '',
    }),
  ];
  const calls = jest
    .spyOn(OpenRouterProvider.prototype, 'streamEvents')
    .mockImplementation(
      // eslint-disable-next-line @typescript-eslint/require-await
      async function* () {
        yield { type: 'delta' as const, content: outputs.shift()! };
      },
    );
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const args = [
    '--cards',
    'r',
    '--qa',
    'q',
    '--reviewer',
    'judge',
    '--case',
    '1',
    '--out',
    'mock-evaluation.md',
  ];
  await run(args);
  expect(calls).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
  await run([...args, '--live']);
  expect(calls.mock.calls.map(([opts]) => opts.model)).toEqual([
    'tutor',
    'tutor',
    'tutor',
    'judge',
    'tutor',
    'judge',
  ]);
  expect(calls.mock.calls[0][0].messages[1].content).toContain(claim);
  expect(calls.mock.calls[3][0].messages[1].content).toContain(question);
  expect(calls.mock.calls[4][0].messages[1].content).toContain(
    '"correctionCheck":true',
  );
  const report = jest.mocked(writeFile).mock.calls[0][1];
  expect(typeof report).toBe('string');
  expect(report).toContain('100%');
  expect(report).toContain(question);
  expect(report).not.toMatch(/socraticTrace|apiKey|professorAnswer/);
});

it('runs all seven scenarios offline with no provider, database or network access', async () => {
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('network disabled'));
  const getRelease = jest
    .spyOn(PrismaKnowledgeClient.prototype, 'getRelease')
    .mockRejectedValue(new Error('database disabled'));
  const stream = jest
    .spyOn(OpenRouterProvider.prototype, 'streamEvents')
    .mockImplementation(() => {
      throw new Error('external provider disabled');
    });
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const args = ['--offline', '--out', 'mock-evaluation.md'];
  await expect(run([...args, '--live'])).rejects.toThrow('OFFLINE_ARGUMENTS');
  const results = await run(args);
  expect(results).toHaveLength(7);
  expect(results.map((r) => r.status)).toEqual(Array(7).fill('通过'));
  expect(results[4].turns[4].answer).toContain('expected payoff');
  expect(fetch).not.toHaveBeenCalled();
  expect(stream).not.toHaveBeenCalled();
  expect(getRelease).not.toHaveBeenCalled();
  const text = jest.mocked(writeFile).mock.calls[0][1];
  expect(text).toContain('离线流程验证');
  expect(text).toContain('共 7 组，完成 21 轮。');
  expect(text).not.toContain('真实模型验收');
});
