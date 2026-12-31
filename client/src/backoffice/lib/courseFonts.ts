export type CourseFontId = 'albert-sans' | 'jost' | 'castoro-titling' | 'libre-baskerville';
export type CourseFontValue = CourseFontId | 'default';

export interface CourseFontDefinition {
  id: CourseFontId;
  family: string;
  displayName: string;
  group: 'rational' | 'literary';
  allCaps?: boolean;
}

export const COURSE_DEFAULT_FONT_STACK =
  'Inter, "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

/** Supported course text fonts (shared contract with Portal). */
export const COURSE_FONTS: readonly CourseFontDefinition[] = [
  { id: 'albert-sans', family: 'Albert Sans', displayName: 'Albert Sans', group: 'rational' },
  { id: 'jost', family: 'Jost', displayName: 'Jost', group: 'rational' },
  {
    id: 'castoro-titling',
    family: 'Castoro Titling',
    displayName: 'Castoro Titling',
    group: 'literary',
    allCaps: true,
  },
  {
    id: 'libre-baskerville',
    family: 'Libre Baskerville',
    displayName: 'Libre Baskerville',
    group: 'literary',
  },
];

/** Font ids accepted on `data-font`, plus the reset value. */
export const COURSE_FONT_VALUES: readonly CourseFontValue[] = [
  'albert-sans',
  'jost',
  'castoro-titling',
  'libre-baskerville',
  'default',
];

export const DEFAULT_FONT_COMMAND = '__lg_default_font__';

const FONT_VALUES: ReadonlySet<string> = new Set(COURSE_FONT_VALUES);
const FONT_FAMILIES = new Map<string, CourseFontId>(
  COURSE_FONTS.map((font) => [font.family.toLowerCase(), font.id]),
);

export function isCourseFontValue(value: string | null | undefined): value is CourseFontValue {
  return Boolean(value) && FONT_VALUES.has(value as string);
}

export function courseFontById(id: string): CourseFontDefinition | undefined {
  return COURSE_FONTS.find((font) => font.id === id);
}

/** Inline `fontFamily` value for a font id (or the app default stack). */
export function courseFontStack(id: string): string {
  const font = courseFontById(id);
  return font ? `"${font.family}", ${COURSE_DEFAULT_FONT_STACK}` : COURSE_DEFAULT_FONT_STACK;
}

function cleanFamilyName(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').toLowerCase();
}

function firstCssFamily(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    const end = trimmed.indexOf(quote, 1);
    if (end > 0) return trimmed.slice(1, end);
  }
  return trimmed.split(',')[0] ?? '';
}

/** Map a generated font name/CSS value to a contract font value. */
export function generatedFontValue(value: string): CourseFontValue | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const first = firstCssFamily(trimmed);
  const cleaned = cleanFamilyName(first);
  if (cleaned === DEFAULT_FONT_COMMAND) return 'default';
  return FONT_FAMILIES.get(cleaned) ?? null;
}

function nearestFontAncestor(element: Element, editor: HTMLElement): HTMLElement | null {
  let current = element.parentElement;
  while (current && current !== editor) {
    if (current.hasAttribute('data-font')) return current;
    current = current.parentElement;
  }
  return null;
}

function isPureFontSpan(element: Element): element is HTMLElement {
  return (
    element.tagName === 'SPAN' &&
    element.attributes.length === 1 &&
    isCourseFontValue(element.getAttribute('data-font'))
  );
}

function unwrap(element: Element) {
  const parent = element.parentNode;
  if (!parent) return;
  while (element.firstChild) parent.insertBefore(element.firstChild, element);
  element.remove();
}

/**
 * The generated font node covers selected text only (Chromium splits existing
 * spans at selection edges), so any older data-font inside it is fully
 * selected and must not keep overriding the newly chosen font.
 */
function clearDescendantFonts(root: HTMLElement) {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('[data-font]'))) {
    if (!root.contains(element)) continue;
    element.removeAttribute('data-font');
    if (element.tagName === 'SPAN' && element.attributes.length === 0) unwrap(element);
  }
}

function turnIntoFontSpan(element: HTMLElement, value: CourseFontValue): HTMLElement {
  if (element.tagName === 'SPAN') {
    element.setAttribute('data-font', value);
    return element;
  }
  const span = element.ownerDocument.createElement('span');
  span.setAttribute('data-font', value);
  span.append(...Array.from(element.childNodes));
  element.replaceWith(span);
  return span;
}

function normalizeGeneratedFont(element: HTMLElement, value: CourseFontValue, editor: HTMLElement): HTMLElement | null {
  if (element.tagName === 'SPAN' && element.hasAttribute('style')) {
    element.style.removeProperty('font-family');
    if (!element.getAttribute('style')) element.removeAttribute('style');
  }
  clearDescendantFonts(element);

  const parent = element.parentElement;
  if (
    parent &&
    parent !== editor &&
    isPureFontSpan(parent) &&
    parent.childNodes.length === 1 &&
    parent.firstChild === element
  ) {
    const grandParent = nearestFontAncestor(parent, editor);
    if (value === 'default') {
      if (grandParent && grandParent.dataset.font !== 'default') {
        parent.dataset.font = 'default';
        unwrap(element);
        return parent;
      }
      parent.replaceWith(...Array.from(element.childNodes));
      return null;
    }
    if (grandParent && grandParent.dataset.font === value) {
      parent.replaceWith(...Array.from(element.childNodes));
      return null;
    }
    if (parent.dataset.font === value) {
      unwrap(element);
      return parent;
    }
    parent.dataset.font = value;
    unwrap(element);
    return parent;
  }

  const ancestor = nearestFontAncestor(element, editor);
  if (value === 'default') {
    if (ancestor && ancestor.dataset.font !== 'default') return turnIntoFontSpan(element, 'default');
    unwrap(element);
    return null;
  }
  if (ancestor && ancestor.dataset.font === value) {
    unwrap(element);
    return null;
  }
  return turnIntoFontSpan(element, value);
}

/** Remove pure font spans nested inside an ancestor that already has the same value. */
function removeSameValueNesting(root: HTMLElement, editor: HTMLElement) {
  for (const span of Array.from(root.querySelectorAll<HTMLElement>('span[data-font]'))) {
    if (!root.contains(span) || !isPureFontSpan(span)) continue;
    let ancestor = span.parentElement;
    let redundant = false;
    while (ancestor && ancestor !== editor) {
      if (ancestor.hasAttribute('data-font') && ancestor.dataset.font === span.dataset.font) {
        redundant = true;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (redundant) unwrap(span);
  }
}

/**
 * Convert the `<font face>` / inline `font-family` nodes produced by
 * `document.execCommand('fontName')` into contract `span[data-font]` markup.
 * Nodes that already existed before the command can be passed in `existing`
 * so pasted/imported markup is left untouched.
 */
export function normalizeEditorFonts(editor: HTMLElement, existing?: ReadonlySet<Element>) {
  const candidates = Array.from(
    editor.querySelectorAll<HTMLElement>('font[face], span[style*="font-family"]'),
  );
  const touched = new Set<HTMLElement>();
  for (const element of candidates) {
    if (existing?.has(element) || !editor.contains(element)) continue;
    const raw = element.tagName === 'FONT'
      ? element.getAttribute('face') ?? ''
      : element.style.fontFamily;
    const value = generatedFontValue(raw);
    if (!value) continue;
    const result = normalizeGeneratedFont(element, value, editor);
    if (result) touched.add(result);
  }
  for (const root of touched) {
    if (editor.contains(root)) removeSameValueNesting(root, editor);
  }
}

function isEmptyFontSpan(element: HTMLElement): boolean {
  return (
    element.tagName === 'SPAN' &&
    element.attributes.length === 1 &&
    isCourseFontValue(element.getAttribute('data-font')) &&
    element.textContent === '' &&
    !element.querySelector('img, br, svg, video, audio, iframe, figure, picture, canvas')
  );
}

/**
 * Drop empty `span[data-font]` wrappers left behind by editing commands
 * (for example undo/redo). Only the one-attribute spans produced by the font
 * control are removed; whitespace-only, media-bearing and attributed spans stay.
 */
export function removeEmptyFontSpans(editor: HTMLElement) {
  let removed = true;
  while (removed) {
    removed = false;
    for (const element of Array.from(editor.querySelectorAll<HTMLElement>('span[data-font]'))) {
      if (!editor.contains(element) || !isEmptyFontSpan(element)) continue;
      element.remove();
      removed = true;
    }
  }
}

/** The font active at the selection anchor (nearest `[data-font]` inside the editor). */
export function fontValueAtSelection(editor: HTMLElement, selection: Selection | null): CourseFontValue {
  const anchor = selection?.anchorNode;
  if (!anchor || !editor.contains(anchor)) return 'default';
  let element: Element | null = anchor instanceof Element ? anchor : anchor.parentElement;
  while (element && element !== editor) {
    const value = element.getAttribute('data-font');
    if (isCourseFontValue(value)) return value;
    element = element.parentElement;
  }
  return 'default';
}

const BLOCK_SELECTOR = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,div,td,th';

/** Apply a font to a collapsed caret: nearest font element, else its block. */
export function applyFontToCollapsedCaret(
  editor: HTMLElement,
  selection: Selection,
  value: CourseFontValue,
): boolean {
  const anchor = selection.anchorNode;
  if (!anchor || !editor.contains(anchor)) return false;
  const element = anchor instanceof Element ? anchor : anchor.parentElement;
  if (!element) return false;
  let current: Element | null = element;
  let fontElement: HTMLElement | null = null;
  while (current && current !== editor) {
    if (current instanceof HTMLElement && current.hasAttribute('data-font')) {
      fontElement = current;
      break;
    }
    current = current.parentElement;
  }
  if (fontElement) {
    if (value === 'default') {
      if (fontElement.matches(BLOCK_SELECTOR)) fontElement.removeAttribute('data-font');
      else fontElement.dataset.font = 'default';
    } else {
      fontElement.dataset.font = value;
    }
    return true;
  }
  const block = element.closest<HTMLElement>(BLOCK_SELECTOR);
  if (!block || block === editor || !editor.contains(block)) return false;
  if (value === 'default') block.removeAttribute('data-font');
  else block.dataset.font = value;
  return true;
}
