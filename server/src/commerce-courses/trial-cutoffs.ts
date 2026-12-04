/** A language map can explicitly clear a cut-off. Only the default may use the legacy scalar. */
export function trialCutoffFor<T>(
  byLanguage: Record<string, T | null> | null | undefined,
  language: string,
  defaultLanguage: string,
  legacy: T | null | undefined,
): T | null {
  if (byLanguage && Object.prototype.hasOwnProperty.call(byLanguage, language)) {
    return byLanguage[language] ?? null;
  }
  return language === defaultLanguage ? (legacy ?? null) : null;
}
