import { appendFile, mkdir } from 'node:fs/promises';
import { AiChatLogger } from './ai-chat-logger';

jest.mock('node:fs/promises', () => ({
  mkdir: jest.fn(),
  appendFile: jest.fn(),
}));

const mockedMkdir = mkdir as jest.MockedFunction<typeof mkdir>;
const mockedAppend = appendFile as jest.MockedFunction<typeof appendFile>;

const entry = {
  courseId: 'course-1',
  releaseId: 'release-1',
  mode: 'LECTURE' as const,
  channel: 'admin' as const,
  provider: 'openrouter',
  model: 'openai/gpt-x',
  historyCount: 4,
  latencyMs: 1234,
  status: 'ok' as const,
  question: `第一行\n${'问'.repeat(100)}`,
  answer: '答'.repeat(100),
};

describe('AiChatLogger（§4.4.2 第 7 步）', () => {
  it('可记录编译指纹，不保存完整 Prompt 或密钥', async () => {
    const evidence = {
      route: 'course_context' as const,
      context: 'retrieval' as const,
      sources: [
        {
          pageTitle: 'Lesson 1',
          heading: 'State',
          sourceLevel: 'lesson' as const,
          contentHash: 'b'.repeat(64),
        },
      ],
    };
    await new AiChatLogger().write({
      ...entry,
      promptHash: 'a'.repeat(64),
      evidence,
    });
    const parsed = JSON.parse(
      mockedAppend.mock.calls[0][1] as string,
    ) as Record<string, unknown>;
    expect(parsed.promptHash).toBe('a'.repeat(64));
    expect(parsed.evidence).toEqual(evidence);
    expect(parsed).not.toHaveProperty('systemPrompt');
    expect(parsed).not.toHaveProperty('apiKey');
  });
  beforeEach(() => {
    mockedMkdir.mockReset().mockResolvedValue(undefined);
    mockedAppend.mockReset().mockResolvedValue(undefined);
  });

  it('records elapsed stages on interrupted learner requests', async () => {
    const timingMs = { release: 8, teaching: 89_992, retrieval: 32 };
    await new AiChatLogger().write({
      ...entry,
      status: 'error',
      channel: 'learner',
      timingMs,
      deadlineExceeded: true,
    });
    expect(JSON.parse(mockedAppend.mock.calls[0][1] as string)).toMatchObject({
      timingMs,
      deadlineExceeded: true,
    });
  });

  it('按自然日追加一行 JSON，只保留预览与字符数', async () => {
    await new AiChatLogger().write(entry);

    expect(mockedMkdir).toHaveBeenCalledTimes(1);
    expect(mockedAppend).toHaveBeenCalledTimes(1);
    const [file, content, encoding] = mockedAppend.mock.calls[0];
    expect(file).toMatch(/app-logs[\\/]ai-chat-\d{4}-\d{2}-\d{2}\.log$/);
    expect(encoding).toBe('utf8');

    const line = (content as string).trim();
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed.courseId).toBe('course-1');
    expect(parsed.releaseId).toBe('release-1');
    expect(parsed.mode).toBe('LECTURE');
    expect(parsed.channel).toBe('admin');
    expect(parsed.model).toBe('openai/gpt-x');
    expect(parsed.status).toBe('ok');
    expect(parsed.questionChars).toBe(entry.question.length);
    expect(parsed.answerChars).toBe(100);
    // 换行被压平，且截断到 80 字 + 省略号
    expect(parsed.question).toBe(`第一行 ${'问'.repeat(76)}…`);
    expect(parsed.answer).toBe(`${'答'.repeat(80)}…`);
    // 字段集合精确匹配：多出任何字段（如 apiKey/baseUrl）都会失败
    expect(Object.keys(parsed).sort()).toEqual(
      [
        'answer',
        'answerChars',
        'channel',
        'courseId',
        'historyCount',
        'latencyMs',
        'mode',
        'model',
        'provider',
        'question',
        'questionChars',
        'releaseId',
        'status',
        'ts',
      ].sort(),
    );
  });

  it('写盘失败仅告警，不向调用方抛出', async () => {
    mockedAppend.mockRejectedValueOnce(new Error('disk full'));
    await expect(new AiChatLogger().write(entry)).resolves.toBeUndefined();
  });

  it('按请求 ID 记录清洗后的上游错误阶段与错误码', async () => {
    const upstreamError = {
      stage: 'response_headers' as const,
      codes: ['UND_ERR_SOCKET'],
    };
    await new AiChatLogger().write({
      ...entry,
      requestId: 'request-1',
      status: 'error',
      upstreamError,
    });
    const parsed: unknown = JSON.parse(mockedAppend.mock.calls[0][1] as string);
    expect(parsed).toMatchObject({ requestId: 'request-1', upstreamError });
  });
});
