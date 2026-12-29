import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { EvaluationSessions } from './evaluation-sessions';
import type { EvaluationSnapshot } from './evaluation-execution';
import type { EvaluationConfig } from './evaluation.service';

const url = process.env.RELEASE_WORKSPACE_TEST_DATABASE_URL;
(url ? describe : describe.skip)('admin evaluation across replicas', () => {
  const clients = [0, 1].map(() => new Pool({ connectionString: url, max: 1 }));
  const [a, b] = clients.map(pool => new EvaluationSessions({
    pool: () => pool,
    query: async <T extends QueryResultRow>(text: string, args?: readonly unknown[]) =>
      (await pool.query<T>(text, args?.slice())).rows,
  }));
  const owner = randomUUID();
  const config = { courseId: 'demo', modes: ['LECTURE'] } as EvaluationConfig;
  const snapshot = { runtime: { model: 'fixture' } } as EvaluationSnapshot;
  afterAll(async () => {
    await clients[0].query('DELETE FROM ai_evaluation_sessions WHERE owner=$1',[owner]);
    await Promise.all(clients.map(pool => pool.end()));
  });
  it('shares one snapshot, checks owner and expiry, and holds no connection while streaming', async () => {
    const { id } = await a.create(owner, config, snapshot);
    const skipped = jest.fn();
    await expect(b.answer(id, 'other', skipped)).rejects.toThrow('SESSION_EXPIRED');
    await b.answer(id, owner, async session => {
      expect(session).toEqual({owner, config, snapshot});
      expect(clients[1].idleCount).toBe(1);
      await expect(a.answer(id, owner, skipped)).rejects.toThrow('SESSION_BUSY');
    });
    await expect(a.answer(id, owner, async () => { throw new Error('fault'); })).rejects.toThrow('fault');
    await b.answer(id, owner, async () => {});
    await clients[0].query("UPDATE ai_evaluation_sessions SET expires_at=now() WHERE id=$1",[id]);
    await expect(a.answer(id, owner, skipped)).rejects.toThrow('SESSION_EXPIRED');
    expect(skipped).not.toHaveBeenCalled();
  });
  it('recovers a lost owner without allowing its stale completion to release the new lease', async () => {
    const { id } = await a.create(owner, config, snapshot);
    let resume!: () => void;
    const hold = new Promise<void>(resolve => {resume = resolve;});
    let claimed!: () => void;
    const ready = new Promise<void>(resolve => {claimed = resolve;});
    const old = a.answer(id, owner, async () => { claimed(); await hold; });
    await ready;
    await clients[0].query("UPDATE ai_evaluation_sessions SET lease_until=now() WHERE id=$1",[id]);
    await b.answer(id, owner, async () => {
      resume();
      await old;
      await expect(a.answer(id, owner, jest.fn())).rejects.toThrow('SESSION_BUSY');
    });
  });
});
