import { randomUUID } from 'node:crypto';
import { HttpKnowledgeClient } from '../ai/knowledge/http-knowledge.client';
import { qaGeneration } from '../knowledge/professor-qa-parts';
import type { PrismaService } from '../prisma/prisma.service';
import { KsInternalController } from './ks-internal.controller';
import { PrismaKnowledgeClient } from './prisma-knowledge.client';
import { TurnEmbeddings } from './turn-embeddings';

const vector = Array.from({ length: 1536 }, (_, i) => (i - 500) / 1536);
const query = 'When did it begin?';
function setup() {
  const embedding = {
    model: 'embed',
    embedQuery: jest
      .fn<Promise<number[]>, [string, number?]>()
      .mockResolvedValue(vector),
  };
  const raw = jest.fn().mockResolvedValue([]);
  const db = {
    $executeRaw: jest.fn(),
    $queryRaw: (sql: TemplateStringsArray) =>
      Promise.resolve(
        sql[0].includes('activeGeneration')
          ? [{ generation: qaGeneration(embedding.model) }]
          : [],
      ),
    $queryRawUnsafe: raw,
    $transaction: (reads: Promise<unknown>[]) => Promise.all(reads),
  } as unknown as PrismaService;
  const client = new PrismaKnowledgeClient(db, embedding);
  const controller = new KsInternalController(client);
  const http = new HttpKnowledgeClient({
    baseUrl: 'https://ks.example',
    fetchImpl: async (url, init) => {
      if (typeof url !== 'string' || typeof init?.body !== 'string')
        throw new Error('Expected a JSON retrieval request');
      const body = JSON.parse(init.body) as {
        query: string;
        topK?: number;
      };
      const data = url.endsWith('/qa/retrieve')
        ? await controller.retrieveProfessorQa('r', body)
        : await controller.retrieveChunks('r', body);
      return Response.json({ data });
    },
  });
  return { embedding, raw, client, http };
}

describe.each(['client', 'http'] as const)('one Tutor turn via %s', (kind) => {
  it('reuses the vector but repeats Wiki reads, keeps topK and isolates turns', async () => {
    const env = setup();
    const ks = env[kind];
    const turn = ks.forTutorTurn();
    const answer = await turn.retrieveProfessorQa!('c', 'r', query, ['card']);
    expect(answer).toMatchObject({ status: 'ready' });
    expect(answer).not.toHaveProperty('embeddingToken');
    await turn.retrieveChunks('r', query, 2);
    await turn.retrieveChunks('r', query, 4);
    expect(env.embedding.embedQuery.mock.calls).toEqual([[query, 4000]]);
    expect(env.raw).toHaveBeenCalledTimes(4);
    for (const [index, topK] of [
      [1, 2],
      [3, 4],
    ]) {
      expect(env.raw).toHaveBeenNthCalledWith(
        index,
        expect.stringContaining('embedding <=>'),
        JSON.stringify(vector),
        'r',
        topK,
        expect.any(String),
      );
    }
    await turn.retrieveChunks('r', query + ' ');
    await turn.retrieveChunks('r', '何时开始？');
    await ks.forTutorTurn().retrieveChunks('r', query);
    expect(env.embedding.embedQuery).toHaveBeenCalledTimes(4);
  });

  it('reports a keyword-only Wiki lookup for this turn only', async () => {
    const env = setup();
    const turn = env[kind].forTutorTurn();
    env.embedding.embedQuery.mockRejectedValueOnce(new Error('timeout'));
    await expect(turn.retrieveChunks('r', query)).resolves.toEqual([]);
    expect(turn.wikiDegraded).toBe(true);
    expect(env[kind].forTutorTurn().wikiDegraded).toBe(false);
    expect(env.embedding.embedQuery).toHaveBeenCalledTimes(1);
  });

  it('does not poison Wiki after a QA failure and never retries QA', async () => {
    const env = setup();
    env.embedding.embedQuery.mockRejectedValueOnce(new Error('timeout'));
    const turn = env[kind].forTutorTurn();
    expect(
      await turn.retrieveProfessorQa!('c', 'r', query, ['card']),
    ).toMatchObject({ status: 'degraded' });
    await turn.retrieveChunks('r', query);
    await turn.retrieveChunks('r', query);
    expect(env.embedding.embedQuery.mock.calls).toEqual([
      [query, 4000],
      [query, undefined],
    ]);
  });
});

it('never blocks a parallel HTTP read on a different SQL request', async () => {
  const { http, embedding } = setup();
  const turn = http.forTutorTurn();
  await Promise.all([
    turn.retrieveChunks('r', query, 2),
    turn.retrieveChunks('r', query, 3),
  ]);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(2);
  await turn.retrieveChunks('r', query);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(2);
});

it('shares only simultaneous requests with the same budget in the same turn', async () => {
  const { embedding, client } = setup();
  const a = client.forTutorTurn(),
    b = client.forTutorTurn();
  await Promise.all([
    a.retrieveChunks('r', query),
    a.retrieveChunks('r', query),
    b.retrieveChunks('r', query),
  ]);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(2);
  await a.retrieveChunks('r2', query);
  embedding.model = 'other';
  await a.retrieveChunks('r', query);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(4);
  const simultaneous = new TurnEmbeddings(embedding).client('r');
  await Promise.all([
    simultaneous.embedQuery(query, 4000),
    simultaneous.embedQuery(query),
  ]);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(6);
});

it.each([[1], [...vector.slice(1), NaN]].map((bad) => ({ bad })))(
  'never saves a malformed QA vector',
  async ({ bad }) => {
    const { client, embedding } = setup();
    embedding.embedQuery.mockResolvedValueOnce(bad);
    const turn = client.forTutorTurn();
    expect(
      await turn.retrieveProfessorQa('c', 'r', query, ['card']),
    ).toMatchObject({ status: 'degraded' });
    await turn.retrieveChunks('r', query);
    expect(embedding.embedQuery).toHaveBeenCalledTimes(2);
  },
);

it('ignores a hint with another turn, text, release, provider, model or expired lifetime', async () => {
  const { embedding } = setup();
  const id = randomUUID();
  const first = new TurnEmbeddings(embedding, { id });
  await first.client('r').embedQuery(query);
  const token = first.token!;
  expect(token.length).toBeGreaterThan(0);
  const valid = { id, token };
  await new TurnEmbeddings(embedding, valid).client('r').embedQuery(query);
  expect(embedding.embedQuery).toHaveBeenCalledTimes(1);
  await new TurnEmbeddings(embedding, { id: randomUUID(), token })
    .client('r')
    .embedQuery(query);
  await new TurnEmbeddings(embedding, valid)
    .client('r')
    .embedQuery(query + '?');
  await new TurnEmbeddings(embedding, valid).client('r2').embedQuery(query);
  await new TurnEmbeddings({ ...embedding }, valid)
    .client('r')
    .embedQuery(query);
  await new TurnEmbeddings({ ...embedding, model: 'other' }, valid)
    .client('r')
    .embedQuery(query);
  await new TurnEmbeddings(embedding, { id, token: 'bad' })
    .client('r')
    .embedQuery(query);
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 130000);
  try {
    await new TurnEmbeddings(embedding, valid).client('r').embedQuery(query);
  } finally {
    clock.mockRestore();
  }
  expect(embedding.embedQuery).toHaveBeenCalledTimes(8);
});

it('still accepts the original KS responses when the server has no turn support', async () => {
  const client = new HttpKnowledgeClient({
    baseUrl: 'https://ks.example',
    fetchImpl: jest
      .fn()
      .mockResolvedValueOnce(
        Response.json({ data: { status: 'ready', cardIds: ['a'] } }),
      )
      .mockResolvedValueOnce(Response.json({ data: [] })),
  }).forTutorTurn();
  await expect(
    client.retrieveProfessorQa!('c', 'r', query, ['a']),
  ).resolves.toEqual({ status: 'ready', cardIds: ['a'] });
  await expect(client.retrieveChunks('r', query)).resolves.toEqual([]);
});
