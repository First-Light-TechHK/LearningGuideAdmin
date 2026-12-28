// Each checkpoint is immutable. A reader may remove that key after comparing it,
// even if another tab has since written a newer checkpoint for the same page.
const prefix = 'kg.drafts.v1:'

interface DraftContents {
  workspaceStamp?: string
  pageStamp?: string
  title: string
  contentMd: string
  sectionTags: Record<string, string[]>
}

type PageVersion = Pick<DraftContents, 'workspaceStamp' | 'pageStamp'> & { pageId: string }

const lastWritten = new Map<string, string>()

const employeePrefix = (employeeId: string) => prefix + encodeURIComponent(employeeId) + ':'
const pagePrefix = (employeeId: string, pageId: string) => employeePrefix(employeeId) + encodeURIComponent(pageId) + ':'

function keysWithPrefix(namespace: string): string[] {
  try {
    return Object.keys(localStorage).filter(key => key.startsWith(namespace))
  } catch {
    return []
  }
}

function readCheckpoint(key: string) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const contents = JSON.parse(raw) as DraftContents
    if (typeof contents?.contentMd !== 'string' || typeof contents.title !== 'string' ||
        !contents.sectionTags || typeof contents.sectionTags !== 'object' || Array.isArray(contents.sectionTags)) return null
    return { key, contents, savedAt: Number(key.slice(key.lastIndexOf(':') + 1).split('-')[0]) }
  } catch {
    return null
  }
}

export function removeLocalCheckpoint(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    /* Storage is optional. */
  }
}

export function persistLocalDraft(employeeId: string, pageId: string, contents: DraftContents) {
  try {
    const namespace = pagePrefix(employeeId, pageId)
    const previous = lastWritten.get(namespace)
    const raw = JSON.stringify(contents)
    if (previous && localStorage.getItem(previous) === raw) return
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    const key = namespace + Date.now() + '-' + id
    localStorage.setItem(key, raw)
    lastWritten.set(namespace, key)
    if (previous) removeLocalCheckpoint(previous)
  } catch {
    /* Preserve the previous checkpoint if the new one could not be written. */
  }
}

export function latestLocalDraft(employeeId: string, page: PageVersion) {
  if (!page.pageStamp) return null
  const keys = keysWithPrefix(pagePrefix(employeeId, page.pageId)).sort().reverse()
  for (const key of keys) {
    const checkpoint = readCheckpoint(key)
    const local = checkpoint?.contents
    if (local?.pageStamp === page.pageStamp && local.workspaceStamp === page.workspaceStamp) return checkpoint
  }
  return null
}

function canonicalDraftTags(tags: Record<string, string[]>) {
  return JSON.stringify(Object.entries(tags).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  ))
}

export function sameDraftContents(left: DraftContents, right: DraftContents) {
  return left.title === right.title && left.contentMd === right.contentMd &&
    canonicalDraftTags(left.sectionTags) === canonicalDraftTags(right.sectionTags)
}

export function clearSavedLocalDraft(employeeId: string, draft: PageVersion & DraftContents) {
  if (!draft.pageStamp) return
  for (const key of keysWithPrefix(pagePrefix(employeeId, draft.pageId))) {
    const local = readCheckpoint(key)?.contents
    if (local?.pageStamp === draft.pageStamp && local.workspaceStamp === draft.workspaceStamp &&
        sameDraftContents(local, draft)) removeLocalCheckpoint(key)
  }
}

export function clearReplacedLocalDrafts(employeeId: string, page: PageVersion) {
  for (const key of keysWithPrefix(pagePrefix(employeeId, page.pageId))) {
    const local = readCheckpoint(key)?.contents
    if (local && local.workspaceStamp === page.workspaceStamp) removeLocalCheckpoint(key)
  }
}

export function captureLocalDraftCleanup(employeeId: string | null, pageIds: readonly string[]) {
  const captured = new Map<string, string[]>()
  if (employeeId && pageIds.length) {
    const namespace = employeePrefix(employeeId)
    for (const pageId of pageIds) captured.set(encodeURIComponent(pageId), [])
    for (const key of keysWithPrefix(namespace)) {
      const page = key.slice(namespace.length).split(':', 1)[0]
      captured.get(page)?.push(key)
    }
  }
  return (deleted: readonly string[] = pageIds) => {
    for (const id of deleted) captured.get(encodeURIComponent(id))?.forEach(removeLocalCheckpoint)
  }
}

export function clearEmployeeKnowledgeDrafts(employeeId: string) {
  const namespace = employeePrefix(employeeId)
  keysWithPrefix(namespace).forEach(removeLocalCheckpoint)
  for (const key of lastWritten.keys()) {
    if (key.startsWith(namespace)) lastWritten.delete(key)
  }
}
