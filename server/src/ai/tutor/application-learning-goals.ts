export type Link = { before: string; after: string; anchor: string };
type Check = { key: string; anchor: string };
const fields = {
  before: { type: 'string' },
  after: { type: 'string' },
  anchor: { type: 'string' },
};
export const linkSchema = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(fields),
    properties: fields,
  },
};

// A dependency can prioritise an existing gap. It cannot add a criterion,
// discard credit earned out of order, or require the reference solution.
export function learningGoals(
  checks: Check[],
  raw: unknown,
  sources: string[],
) {
  const keys = new Set(checks.map((c) => c.key));
  const links: Link[] = [];
  if (Array.isArray(raw))
    for (const row of raw.slice(0, 100) as Link[]) {
      if (
        !row ||
        !keys.has(row.before) ||
        !keys.has(row.after) ||
        row.before === row.after ||
        typeof row.anchor !== 'string' ||
        row.anchor.trim().length < 3 ||
        row.anchor.length > 180 ||
        !sources.some((s) => s.includes(row.anchor)) ||
        links.some((x) => x.before === row.before && x.after === row.after)
      )
        continue;
      links.push({ before: row.before, after: row.after, anchor: row.anchor });
    }
  const ordered: Check[] = [];
  const pending = new Set(keys);
  while (pending.size) {
    const ready = checks.find(
      (c) =>
        pending.has(c.key) &&
        !links.some((l) => l.after === c.key && pending.has(l.before)),
    );
    if (!ready) return { checks };
    ordered.push(ready);
    pending.delete(ready.key);
  }
  return links.length ? { checks: ordered, links } : { checks };
}

export function goalProgress(
  checks: Check[],
  links: Link[] | undefined,
  done: { key: string }[],
  partial: string[],
) {
  const satisfied = (k: string) => done.some((d) => d.key === 'goal:' + k);
  return checks.map(({ key, anchor }) => {
    const dependsOn = (links ?? [])
      .filter((x) => x.after === key && !satisfied(x.before))
      .map((x) => 'goal:' + x.before);
    const status = satisfied(key)
      ? 'satisfied'
      : dependsOn.length
        ? 'blocked'
        : partial.includes(key)
          ? 'partial'
          : 'unmet';
    return { id: 'goal:' + key, status, dependsOn, remainingNeed: anchor };
  });
}
export type ProbeRecord = {
  key: string;
  purpose: string;
  gap: string;
  revision?: number;
  help?: boolean;
};
type ProbeContext = {
  candidate: string;
  previous?: string;
  known: string;
  assisted?: boolean;
  contribution?: string;
};

import {
  changedObject,
  probeFocus,
  changedNotation,
  changedRestriction,
  smallerScope,
} from './socratic-probe';

export function duplicateProbe(
  records: ProbeRecord[],
  purpose: string | undefined,
  key: string | undefined,
  gap: string,
  revision: number,
  help: boolean,
  context?: ProbeContext,
) {
  if (context?.candidate && context.previous) {
    const { candidate, previous, known, assisted, contribution } = context;
    if (
      changedNotation(previous, candidate) ||
      changedRestriction(previous, candidate) ||
      smallerScope(previous, candidate)
    )
      return false;
    const normalize = (s: string) =>
      s
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s\p{P}]/gu, '');
    if (normalize(previous) === normalize(candidate)) return true;
    const before = probeFocus(previous, known),
      after = probeFocus(candidate, known);
    const newTopic =
      after.topics.some(
        (topic) =>
          !before.topics.includes(topic) &&
          !normalize(previous).includes(normalize(topic)),
      ) ||
      (before.task === after.task && changedObject(previous, candidate, known));
    // Asking which evidence would test a claim is more specific than
    // asking how to test it. This also applies after the learner revises it.
    if (
      after.task === 'verify' &&
      before.task === 'verify' &&
      /(?:证据|依据|\b(?:evidence|proof)\b)/iu.test(candidate) &&
      !/(?:证据|依据|\b(?:evidence|proof)\b)/iu.test(previous)
    )
      return false;
    // A saved same-task record without a revision predates task tracking.
    // Keep the earlier evidence unless the question adds an actual focus.
    if (
      !newTopic &&
      !assisted &&
      purpose &&
      purpose !== 'none' &&
      records.some(
        (p) =>
          p.key === key &&
          p.purpose === purpose &&
          p.gap === gap &&
          p.revision === undefined,
      )
    )
      return true;
    if (
      contribution &&
      /(?:\d\s*[-+*/×÷=]\s*\d|(?:乘以|除以|相乘|相加|求和)|\b(?:divided|multiplied|added|subtracted)\b)/iu.test(
        contribution,
      ) &&
      /(?:列出|展示|写出).{0,12}(?:计算过程|算式)|\b(?:show|share|write out)\s+(?:me\s+)?your (?:calculations?|working|arithmetic)\b/iu.test(
        candidate,
      ) &&
      !newTopic
    )
      return true;
    if (after.task && before.task && after.task === before.task) {
      if (newTopic) return false;
      if (
        contribution &&
        !previous.includes(contribution) &&
        candidate.includes(contribution)
      )
        return false;
      return true;
    }
    if (after.task && before.task && after.task !== before.task) return false;
    if (newTopic || (after.task && !before.task) || assisted) return false;
    if (
      contribution ||
      records.some(
        (p) =>
          p.key === key && p.revision !== undefined && p.revision !== revision,
      )
    )
      return false;
  }
  if (!purpose || purpose === 'none') return false;
  if (purpose === 'repeat')
    return !!context?.previous || revision > 0 || records.length > 0;
  return records.some(
    (p) =>
      p.key === key &&
      p.purpose === purpose &&
      (p.revision === undefined
        ? p.gap === gap.slice(0, 160)
        : p.revision === revision && (!help || p.help === true)),
  );
}
