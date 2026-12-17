/**
 * 草稿脏/净判断的唯一实现（P73：一个语义一个检查器）。
 * 比较方式与 6a833b2 的 mergeDraft 一致：JSON.stringify 逐字段比较。
 */
export function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 用户改过（与基线不同）的字段保留用户值，没改过的跟随最新服务器值。 */
export function keepIfDirty<T>(mine: T, before: T, fresh: T): T {
  return sameValue(mine, before) ? fresh : mine;
}

export function dirtyFields<T extends object>(draft: T, base: T): string[] {
  const keys = new Set([...Object.keys(draft), ...Object.keys(base)]);
  return [...keys].filter((key) => !sameValue((draft as Record<string, unknown>)[key], (base as Record<string, unknown>)[key]));
}

export function isDirty<T extends object>(draft: T, base: T): boolean {
  return dirtyFields(draft, base).length > 0;
}

/**
 * Reconcile the ordered rows of an editor with a refreshed server snapshot.
 * Only the baseline identifies a shared row. Independent insertions stay distinct,
 * including identical text or a local display code also allocated by the server.
 * These editors append new rows and do not expose manual row moves.
 */
export function mergeOrderedDraftRows<T extends { id?: string }>(
  current: T[], base: T[], fresh: T[],
  options: {
    legacyKey?: (row: T) => string | undefined;
    fields: readonly (keyof T)[];
    onConflict?: () => void;
  },
): T[] {
  if (sameValue(current, base)) return fresh;
  const match = (row: T, candidate: T) => {
    if (row.id && candidate.id) return row.id === candidate.id;
    const key = options.legacyKey?.(row);
    return Boolean(key && key === options.legacyKey?.(candidate));
  };
  const remaining = [...current];
  const matchedBase = new Set<T>();
  const resolved = new Map<T, T>();
  const serverAdded: T[] = [];
  for (const remote of fresh) {
    const before = base.find(row => match(row, remote));
    if (!before) {
      serverAdded.push(remote);
      continue;
    }
    matchedBase.add(before);
    const exact = before.id ? remaining.findIndex(row => row.id === before.id) : -1;
    const index = exact >= 0 ? exact : remaining.findIndex(row => match(row, before));
    if (index < 0) {
      // A concurrent remote edit conflicts with a local deletion.
      if (options.fields.some(field => !sameValue(before[field], remote[field]))) {
        options.onConflict?.();
        serverAdded.push(remote);
      }
      continue;
    }
    const [mine] = remaining.splice(index, 1);
    const merged = { ...remote };
    for (const field of options.fields) {
      if (sameValue(mine[field], before[field])) continue;
      if (!sameValue(remote[field], before[field]) && !sameValue(remote[field], mine[field])) {
        options.onConflict?.();
      }
      merged[field] = mine[field];
    }
    resolved.set(mine, merged);
  }
  for (const mine of remaining) {
    const before = base.find(row => !matchedBase.has(row) && match(row, mine));
    if (!before) resolved.set(mine, mine);
    else if (options.fields.some(field => !sameValue(before[field], mine[field]))) {
      // The server deleted this edited row. Retain the text as an unsaved insert.
      options.onConflict?.();
      resolved.set(mine, { ...mine, id: undefined });
    }
  }
  return [...current.flatMap(row => {
    const merged = resolved.get(row);
    return merged ? [merged] : [];
  }), ...serverAdded];
}
