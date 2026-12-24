// Historical snapshots may omit the field. Empty names stay absent in
// serialized snapshots so an old course does not acquire a new content hash.
export function localizedProfessorName(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

export function professorCredit(value: unknown) {
  const professorName = localizedProfessorName(value);
  return professorName ? { professorName } : {};
}
