// The paired suite checks these limits against the publisher and reader.
export const EXHIBIT_COPY_LIMITS = { title: 255, description: 5000, source: 2000 } as const;

export function invalidExhibitCopy(value: string) {
  for (const character of value) {
    if (character.charCodeAt(0) < 32 && !'\n\r\t'.includes(character)) return true;
  }
  return false;
}
