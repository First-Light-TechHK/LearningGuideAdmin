import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EvaluationConfig, EvaluationDatabase } from './evaluation.service';
import type { EvaluationSnapshot } from './evaluation-execution';

type Session = { owner: string; config: EvaluationConfig; snapshot: EvaluationSnapshot };

export class EvaluationSessions {
  constructor(private readonly db: EvaluationDatabase) {}

  async create(owner: string, config: EvaluationConfig, snapshot: EvaluationSnapshot) {
    const id = randomUUID();
    const client = await this.db.pool().connect();
    try {
      await client.query('BEGIN');
      // Serialize only admission to the shared 500-session quota, never generation.
      await client.query('SELECT pg_advisory_xact_lock(731002002)');
      await client.query(
        `DELETE FROM ai_evaluation_sessions WHERE expires_at <= now()
           AND (lease_until IS NULL OR lease_until <= now())`,
      );
      const result = await client.query(
        `INSERT INTO ai_evaluation_sessions(id,owner,config,snapshot)
           SELECT $1,$2,$3::jsonb,$4::jsonb
           WHERE (SELECT count(*) FROM ai_evaluation_sessions) < 500`,
        [id,owner,JSON.stringify(config),JSON.stringify(snapshot)],
      );
      if (!result.rowCount) throw new BadRequestException('SESSION_LIMIT');
      await client.query('COMMIT');
      return { id };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async answer(id: string, owner: string,
    stream: (session: Session, signal: AbortSignal) => Promise<void>,
  ) {
    const lease = randomUUID();
    const [session] = await this.db.query<Session>(
      `UPDATE ai_evaluation_sessions
       SET lease=$3, lease_until=clock_timestamp()+interval '90 seconds'
       WHERE id=$1 AND owner=$2 AND expires_at>clock_timestamp()
         AND (lease_until IS NULL OR lease_until<=clock_timestamp())
       RETURNING owner,config,snapshot`,
      [id,owner,lease],
    );
    if (!session) {
      const rows = await this.db.query(
        'SELECT 1 FROM ai_evaluation_sessions WHERE id=$1 AND owner=$2 AND expires_at>now()',
        [id,owner],
      );
      throw new BadRequestException(rows.length ? 'SESSION_BUSY' : 'SESSION_EXPIRED_START_NEW_TEST');
    }

    const controller = new AbortController();
    let closed = false;
    let renewal: NodeJS.Timeout;
    let watchdog: NodeJS.Timeout;
    const schedule = () => {
      // Stop external work before a successor can claim a disconnected owner.
      watchdog = setTimeout(() => controller.abort(), 60_000);
      watchdog.unref();
      renewal = setTimeout(() => void renew(), 20_000);
      renewal.unref();
    };
    const renew = async () => {
      try {
        const rows = await this.db.query(
          `UPDATE ai_evaluation_sessions SET lease_until=clock_timestamp()+interval '90 seconds'
             WHERE id=$1 AND lease=$2 AND lease_until>clock_timestamp() RETURNING id`,
          [id,lease],
        );
        if (!rows.length) controller.abort();
        if (!closed && !controller.signal.aborted) {
          clearTimeout(watchdog);
          schedule();
        }
      } catch {
        controller.abort();
      }
    };
    schedule();
    try {
      await stream(session, controller.signal);
    } finally {
      closed = true;
      clearTimeout(renewal!);
      clearTimeout(watchdog!);
      await this.db.query(
        `UPDATE ai_evaluation_sessions SET lease=NULL,lease_until=NULL,
           expires_at=clock_timestamp()+interval '30 minutes'
           WHERE id=$1 AND lease=$2 AND lease_until>clock_timestamp()`,
        [id,lease],
      );
    }
  }
}
