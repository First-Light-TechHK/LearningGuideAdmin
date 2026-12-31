/** Preserve authored punctuation and order when mapping nonblank rows to c1…cN. */
export function markingCriteriaLines(value: string): string[] {
  return value.split(/\r\n?|\n/).filter((line) => line.trim());
}

export function validMarkingCriteria(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== 'string') return false;
  const lines = markingCriteriaLines(value);
  return (
    lines.length > 0 &&
    lines.length <= 100 &&
    lines.every(
      (line) => !/^(?:[-*+•—–.。…]+|[(（]?\d+[.)、）]?)$/.test(line.trim()),
    )
  );
}
