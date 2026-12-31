import { createHash } from 'node:crypto';
import type { Page } from '@prisma/client';

// Object key order can change in JSONB. Array order is meaningful. The editor
// treats absent tags and an empty map identically. Hash large documents directly.
export function forEditing(page: Page) {
  const tags = Object.entries(page.sectionTags ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const editStamp = createHash('sha256')
    .update(JSON.stringify([page.id, page.title, tags]))
    .update(page.contentMd ?? '')
    .digest('hex');
  return { ...page, editStamp };
}
