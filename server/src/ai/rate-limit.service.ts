import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * 限流来源：学员个人对话与直播间分开配额（2026-10-23）；
 * 后台 AI Tutor 测试对话单独一个桶，不占学员额度（QA 2026-10-27 A2）。
 */
export type AiRateLimitChannel =
  | 'portal'
  | 'socratic'
  | 'lecture'
  | 'assessment-tutor'
  | 'study-group'
  | 'admin-test'
  | 'batch-test';

type Rule = { key: string; scope: string; limit: number };
type Denial = { scope: string; limit: number; retryAfterMs: number };
interface TutorStore extends RateLimitStore {
  consume(rules: Rule[], windowMs: number): Promise<Denial | undefined>;
}

// If more than one window is full the learner must wait for all of them.
function blocked(
  rules: Rule[],
  hits: Map<string, number[]>,
  now: number,
  windowMs: number,
) {
  let denial: Denial | undefined;
  for (const { key, limit, scope } of rules) {
    const recent = hits.get(key) ?? [];
    const first = recent[recent.length - limit];
    if (first === undefined) continue;
    const retryAfterMs = Math.ceil(first + windowMs - now);
    if (retryAfterMs > (denial?.retryAfterMs ?? 0))
      denial = { scope, limit, retryAfterMs };
  }
  return denial;
}

/** 限流计数的存放处：滑动窗口内未满则记一次并返回 true，满了返回 false 且不记 */
export interface RateLimitStore {
  tryHit(key: string, limit: number, windowMs: number): Promise<boolean>;
}

/** 单进程内存计数：只用于单元测试与本地单实例 */
export class MemoryRateLimitStore implements TutorStore {
  private hits = new Map<string, number[]>();

  consume(rules: Rule[], windowMs: number) {
    const now = Date.now();
    for (const { key } of rules)
      this.hits.set(
        key,
        (this.hits.get(key) ?? []).filter((t) => now - t < windowMs),
      );
    const denied = blocked(rules, this.hits, now, windowMs);
    if (!denied) for (const { key } of rules) this.hits.get(key)?.push(now);
    return Promise.resolve(denied);
  }

  tryHit(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < windowMs);
    const allowed = recent.length < limit;
    if (allowed) recent.push(now);
    this.hits.set(key, recent);
    return Promise.resolve(allowed);
  }
}

/**
 * 数据库计数（表 ai_rate_limit_hits）：多个 Agent 实例共用一份计数，扩容后限流仍然准确。
 * 同一 key 用事务级 advisory lock 串行，"数 + 记" 在一个事务里完成；顺手清掉窗口外的旧记录。
 */
@Injectable()
export class PrismaRateLimitStore implements TutorStore {
  constructor(private readonly prisma: PrismaService) {}

  consume(rules: Rule[], windowMs: number) {
    // The first key is the user-wide bucket for every personal request.
    // Lock it before reading the clock, so queued transactions use a fresh window.
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${rules[0].key}, 0))`;
      const keys = JSON.stringify(rules.map((rule) => rule.key));
      const [{ now }] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      const cutoff = new Date(now.getTime() - windowMs);
      await tx.$executeRaw`DELETE FROM ai_rate_limit_hits WHERE key IN (SELECT jsonb_array_elements_text(${keys}::jsonb)) AND hit_at <= ${cutoff}`;
      const rows = await tx.$queryRaw<
        { key: string; hit_at: Date }[]
      >`SELECT key,hit_at FROM ai_rate_limit_hits WHERE key IN (SELECT jsonb_array_elements_text(${keys}::jsonb)) ORDER BY hit_at`;
      const hits = new Map<string, number[]>();
      for (const { key } of rules)
        hits.set(
          key,
          rows
            .filter((row) => row.key === key)
            .map((row) => row.hit_at.getTime()),
        );
      const denied = blocked(rules, hits, now.getTime(), windowMs);
      if (!denied)
        await tx.$executeRaw`INSERT INTO ai_rate_limit_hits (key,hit_at) SELECT jsonb_array_elements_text(${keys}::jsonb), ${now}::timestamptz`;
      return denied;
    });
  }

  tryHit(key: string, limit: number, windowMs: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      await tx.$executeRaw`
        DELETE FROM ai_rate_limit_hits
        WHERE key = ${key}
          AND hit_at < now() - make_interval(secs => ${windowMs / 1000})`;
      const [{ count }] = await tx.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM ai_rate_limit_hits WHERE key = ${key}`;
      if (count >= limit) return false;
      await tx.$executeRaw`INSERT INTO ai_rate_limit_hits (key) VALUES (${key})`;
      return true;
    });
  }
}

@Injectable()
export class RateLimitService {
  private static readonly WINDOW_MS = 60_000;
  private static readonly LIMITS = {
    portal: 10, // Unidentified legacy clients only.
    socratic: 30,
    'assessment-tutor': 30,
    lecture: 15,
    'batch-test': 20,
    'study-group': 30,
    'admin-test': 30,
    user: 50,
    regenerate: 6,
  };

  constructor(private readonly store: TutorStore) {}

  private limitFor(channel: AiRateLimitChannel): number {
    const fallback = RateLimitService.LIMITS[channel];
    if (channel !== 'study-group' && channel !== 'admin-test') return fallback;
    const envName =
      channel === 'study-group'
        ? 'AI_RATE_LIMIT_STUDY_GROUP_PER_MINUTE'
        : 'AI_RATE_LIMIT_ADMIN_TEST_PER_MINUTE';
    const raw = Number.parseInt(process.env[envName]?.trim() || '', 10);
    return Number.isSafeInteger(raw) && raw > 0 ? raw : fallback;
  }

  async assertAllowed(
    courseId: string,
    channel: AiRateLimitChannel = 'portal',
    identity?: string,
    regenerate = false,
  ): Promise<void> {
    const limits = RateLimitService.LIMITS;
    const personal =
      channel === 'socratic' ||
      channel === 'lecture' ||
      channel === 'assessment-tutor' ||
      channel === 'portal';
    const scope =
      personal && !identity
        ? 'portal'
        : channel === 'portal'
          ? 'socratic'
          : channel;
    const rules: Rule[] = [];
    if (personal && identity)
      rules.push({
        key: JSON.stringify(['user', identity]),
        scope: 'user',
        limit: limits.user,
      });
    const key =
      scope === 'portal'
        ? courseId
        : JSON.stringify([scope, courseId, identity]);
    rules.push({ key, scope, limit: this.limitFor(scope) });
    if (personal && regenerate && identity)
      rules.push({
        key: JSON.stringify(['regenerate', courseId, identity]),
        scope: 'regenerate',
        limit: limits.regenerate,
      });
    const denied = await this.store.consume(rules, RateLimitService.WINDOW_MS);
    if (!denied) return;
    const code =
      denied.scope === 'regenerate'
        ? 'AI_REGENERATE_RATE_LIMITED'
        : denied.scope === 'study-group'
          ? 'AI_GROUP_RATE_LIMITED'
          : 'AI_USER_RATE_LIMITED';
    Logger.warn(
      JSON.stringify({ event: 'ai_rate_limited', channel, ...denied }),
      RateLimitService.name,
    );
    throw new HttpException(
      { code, message: '请求过于频繁，请稍后再试', ...denied },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
