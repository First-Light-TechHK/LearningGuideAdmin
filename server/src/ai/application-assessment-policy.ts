import type { LlmStreamOptions } from './providers/llm-provider.interface';

type Load = {
  attempt: number;
  issues?: string[];
  remaining: number;
  sourceLength: number;
  answerLength: number;
  total: number;
};

// Portal owns the four leases. Every subsequent lease keeps the smaller
// contract, including after a successful partial batch or a transport retry.
export function assessmentPlan(load: Load) {
  const { attempt, remaining, issues = [] } = load;
  const slots = Math.max(1, 5 - attempt);
  const repeatedInvalid =
    attempt >= 3 &&
    issues.some((issue) =>
      [
        'json',
        'empty_or_oversize',
        'invalid_json',
        'invalid_feedback',
        'teaching_incomplete',
      ].includes(issue),
    );
  const split =
    slots > 1 &&
    remaining > 1 &&
    (issues.includes('length') || repeatedInvalid);
  const large = load.total > 12;
  const size = large
    ? Math.ceil(remaining / Math.min(slots, Math.ceil(remaining / 12)))
    : remaining;
  // A failed lease may leave more than 25 rows per remaining call. Keep
  // the token ceiling but allow the model to finish a concise valid batch.
  const count = split ? Math.min(size, Math.ceil(remaining / 2)) : size;
  const compact = attempt > 1 || large;
  const repair =
    compact &&
    count === 1 &&
    issues.some((i) =>
      /\.(evidence|audit_|result_quote|process_quote|quote_|invalid_dependency|invalid_evidence_id|conflict|unsafeReason)/u.test(
        i,
      ),
    );
  const complex = load.sourceLength > 3000 || load.answerLength > 800;
  const minimum = compact
    ? repair
      ? 3072
      : complex || count > 3
        ? 4096
        : 3072
    : complex
      ? 6144
      : count <= 2 && load.answerLength <= 160
        ? 4096
        : 5120;
  const maxOutputTokens = Math.min(
    9000,
    Math.max(minimum, (compact ? 1000 : 1650) + count * (compact ? 310 : 560)),
  );
  return {
    count,
    compact,
    maxOutputTokens,
    mode: repair ? 'repair' : compact ? 'compact' : 'full',
  };
}

export function assessmentSettings(
  model: string,
  maxOutputTokens: number,
): Pick<LlmStreamOptions, 'maxOutputTokens' | 'reasoningEnabled'> {
  // On this structured grading path even low effort can exhaust the entire
  // completion allowance before the first JSON token.
  return model === 'deepseek/deepseek-v4.1-flash'
    ? { maxOutputTokens, reasoningEnabled: false }
    : { maxOutputTokens };
}

export function applicationSampling(
  model: string,
  task: 'grade' | 'repair' | 'judge' | 'match' | 'question' | 'summary',
) {
  if (model !== 'deepseek/deepseek-v4.1-flash') return {};
  return {
    temperature: {
      grade: 0.1,
      repair: 0.05,
      judge: 0.1,
      match: 0.1,
      question: 0.4,
      summary: 0.2,
    }[task],
  };
}
