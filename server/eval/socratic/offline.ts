import type { AiConfigService } from '../../src/ai/ai-config.service';
import type { LlmStreamOptions } from '../../src/ai/providers/llm-provider.interface';
import type {
  KnowledgeClient,
  KnowledgeRelease,
} from '../../src/ks/contract/knowledge-client';
import { assertedMistake } from '../../src/ai/tutor/student-response.fixture';
import { scenarios } from './scenarios';

const share = 'Two doves divide two units equally. Each receives one unit.';
const balance =
  'At a mixed equilibrium, both strategies have equal mean fitness, so neither increases its share.';
const payoff =
  'A cell gives the expected payoff to the row player against the column player.';
const encoding = '改扩展名只会改变文件名，转换格式需要重新编码。';

export function offlineData() {
  const examples = [
    [scenarios[0], share],
    [scenarios[1], balance],
    [scenarios[4], payoff],
    [scenarios[2], encoding],
  ] as const;
  const getRelease = (id: string): Promise<KnowledgeRelease> =>
    Promise.resolve({
      id,
      courseId: id,
      versionTag: 'fixture-' + id,
      pages: [
        {
          title: 'Lesson',
          contentMd:
            id === 'qa' ? encoding : [share, balance, payoff].join('\n\n'),
        },
      ],
      socraticPackage: {
        version: 1,
        references: [],
        misunderstandings: examples
          .filter(([s]) => s.course === id)
          .map(([s, answerMd]) => ({
            id: s.card,
            name: s.card,
            description: s.card,
            answerMd,
            definitions: [],
            questions:
              id === 'qa'
                ? [
                    {
                      id: 'file',
                      depth: 'low',
                      question: '重命名后，图片内部的数据编码变了吗？',
                      answerMd: '编码没有改变，文件仍保存着原来的 PNG 数据。',
                    },
                  ]
                : [],
          })),
      },
    });
  return {
    db: undefined,
    knowledge: {
      getCourse: (id: string) =>
        Promise.resolve({ id, title: 'Fixture', currentReleaseId: id }),
      getRelease,
    } as KnowledgeClient,
    configs: {
      availableModels: () => ['fixture', 'simulator'],
      resolveTutorRun: () =>
        Promise.resolve({
          runtime: {
            provider: 'openrouter',
            model: 'fixture',
            baseUrl: '',
            apiKey: '',
          },
          prompts: { systemPrompt: 'test', welcomeMsg: '' },
          dialoguePrompts: { basePrompt: 'test', modePrompt: 'test' },
        }),
    } as unknown as AiConfigService,
  };
}

// Only replace model outputs. The service still selects cards, signs state and controls the hint cycle.
export function offlineReply(opts: LlmStreamOptions) {
  const system = opts.messages[0].content;
  const raw = opts.messages[1].content;
  if (system.startsWith('Act as a student')) {
    if (raw.includes('图片内部'))
      return raw.includes('字节')
        ? '还是变了，因为文件名决定编码。'
        : '变了，新的后缀会自动改写内容。';
    if (raw.includes('mean fitness'))
      return raw.includes('head count')
        ? 'Equal numbers are required because that is fair.'
        : 'There have to be equal numbers because equilibrium is symmetry.';
    if (raw.includes('row player'))
      return 'The hawk, because it is the player in the row.';
    if (raw.includes('divide two units'))
      return 'One unit, because the two birds share two equally.';
    throw new Error('UNEXPECTED_STUDENT_PROMPT');
  }
  if (system.startsWith('Write one open follow-up')) {
    const { correction } = JSON.parse(raw) as { correction: string };
    const question =
      correction === share
        ? 'If the first bird takes half, what remains for the other bird and why?'
        : correction === payoff
          ? 'In the hawk row and dove column, whose payoff is shown and why?'
          : 'Which equality matters when the two populations differ in size, and why?';
    return JSON.stringify({ question, source: 0, evidence: correction });
  }
  if (system.startsWith('Verify a corrective')) {
    const { excerpt } = JSON.parse(raw) as { excerpt: string };
    return JSON.stringify({
      supported: true,
      answer: excerpt,
      evidence: excerpt,
    });
  }
  if (system.includes('You classify a Socratic tutoring turn.')) {
    const { message, pending } = JSON.parse(raw) as {
      message: string;
      pending?: { question: string; prompted: boolean };
    };
    if (pending) {
      if (message.startsWith('换个问题'))
        return JSON.stringify({ kind: 'new_topic' });
      const correct =
        message.startsWith('One unit') || message.startsWith('The hawk,');
      const hint = pending.question.includes('图片')
        ? '只改文件名时，哪一步操作能改写文件里的字节？'
        : 'What might stay constant even with a different head count?';
      return JSON.stringify({
        kind: correct ? 'correct' : 'incorrect',
        evidence: message,
        hint,
        resolved: correct || pending.prompted,
      });
    }
    const match = scenarios.find((s) =>
      s.steps.some(
        ([text, expectation]) =>
          text === message &&
          (expectation === 'qa' ||
            expectation === 'correctThenAsk' ||
            (s === scenarios[4] && expectation === 'hint')),
      ),
    );
    return JSON.stringify(
      match
        ? {
            kind: 'match',
            cardId: match.card,
            depth: 'low',
            evidence: message,
            hint: 'What does the row identify in a single encounter?',
            ...assertedMistake(message),
          }
        : { kind: 'none' },
    );
  }
  if (!system.includes('SOCRATIC TURN')) throw new Error('UNEXPECTED_PROMPT');
  const message = opts.messages.at(-1)!.content;
  if (message.includes('I still think each cell counts'))
    return JSON.stringify({
      kind: 'incorrect',
      explanation: payoff,
      source: payoff,
      resolved: false,
      question: 'How would you interpret the entry for two doves?',
    });
  if (message.includes('have a hint'))
    return JSON.stringify({
      kind: 'hint',
      question: 'Which quantities could you compare across the two strategies?',
    });
  if (message.includes('recap our progress'))
    return JSON.stringify({ kind: 'summary' });
  if (message.includes('still do not know'))
    return JSON.stringify({
      kind: 'insufficient',
      explanation: balance,
      source: balance,
      resolved: true,
    });
  if (message.includes('summarise our progress'))
    return JSON.stringify({ kind: 'summary_stop', points: [payoff] });
  if (message.includes('stop the exercise'))
    return JSON.stringify({ kind: 'stop' });
  return JSON.stringify({
    kind: 'ask',
    question: message.includes('分母')
      ? '把一张纸平均分成八份，你会怎样记录总份数？'
      : message.includes('payoff matrix')
        ? 'When a hawk meets a dove, what might you record for the hawk?'
        : message.includes('Someone said')
          ? 'How would you check that both birds’ shares add up to the original amount?'
          : 'How would the population shares change if one strategy kept doing better?',
  });
}
