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
export function duplicateProbe(
  records: ProbeRecord[],
  purpose: string | undefined,
  key: string | undefined,
  gap: string,
  revision: number,
  help: boolean,
) {
  if (!purpose || purpose === 'none') return false;
  if (purpose === 'repeat') return true;
  return records.some(
    (p) =>
      p.key === key &&
      p.purpose === purpose &&
      (p.revision === undefined
        ? p.gap === gap.slice(0, 160)
        : p.revision === revision && (!help || p.help === true)),
  );
}
