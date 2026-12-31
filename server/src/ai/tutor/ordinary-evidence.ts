import { createHash } from 'node:crypto';

// Indexed wiki blocks carry JSON-escaped evidence. Verify the underlying
// text, never the page name, reference, wrapper or the learner's history.
function bodyOf(block: string) {
  if (!block.startsWith('{"reference":')) return block;
  try {
    const parsed = JSON.parse(block) as { evidence?: unknown };
    return typeof parsed.evidence === 'string' ? parsed.evidence : '';
  } catch {
    return '';
  }
}

export function ordinaryEvidence(knowledge: string) {
  const sources = new Map<string, string>();
  const markdown = knowledge
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const body = bodyOf(block.trim()).trim();
      if (body.length < 4 || /^#{1,6}\s+[^\n]+$/u.test(body)) return block;
      // Stable across prompt compilation, independent of position. An ID from
      // a different passage cannot silently point at a replacement on retry.
      const id =
        'E-' + createHash('sha256').update(body).digest('hex').slice(0, 12);
      sources.set(id, body);
      return '[' + id + ']\n' + block;
    })
    .join('\n\n');
  return {
    markdown,
    verify(value: unknown) {
      if (typeof value !== 'string' || value.trim().length < 4)
        return 'missing_source' as const;
      const source = value.trim();
      const unwrapped = source.match(/^\[(E-[a-f0-9]{12})\]$/)?.[1] ?? source;
      if (sources.has(unwrapped)) return 'id' as const;
      if (/^\[?E-[\da-f]{12}\]?$/i.test(source))
        return 'unknown_source_id' as const;
      // Older prompts may still give an exact verbatim excerpt.
      for (const body of sources.values())
        if (body.includes(source)) return 'quote' as const;
      return /^\[?E-/i.test(source)
        ? ('unknown_source_id' as const)
        : ('quote_mismatch' as const);
    },
  };
}
