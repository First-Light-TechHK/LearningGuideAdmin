import { courseText } from '../../lib/i18n/courseText';
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from 'react';

import type { Exhibit } from '../../contracts/course';
type Asset = { id: string };
import {
  COURSE_DEFAULT_FONT_STACK,
  COURSE_FONTS,
  DEFAULT_FONT_COMMAND,
  applyFontToCollapsedCaret,
  courseFontById,
  courseFontStack,
  fontValueAtSelection,
  normalizeEditorFonts,
  removeEmptyFontSpans,
  type CourseFontValue,
} from '../../lib/courseFonts';
import { uploadFileWithProgress } from '../../lib/upload';
import { Modal } from './shared';
import { buttonStyle, exhibitTypeLabel, inputStyle } from './shared-utils';
import { focusTextLearningPoint, readTextLearningPoint, replaceTextLearningPointTitle, type TextLearningPoint } from './textLearningPoints';

type TextLearningPointTarget = TextLearningPoint & { index: number };

export interface TextEditorHandle {
  locatePoint(target: TextLearningPointTarget): void;
  renamePoint(target: TextLearningPointTarget, title: string): boolean;
  demotePoint(target: TextLearningPointTarget): void;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

type SelectionPoint = { path: number[]; offset: number };
type SelectionEnds = { start: SelectionPoint | null; end: SelectionPoint | null };
type EditorSnapshot = SelectionEnds & { html: string };
type EditorHistory = {
  undo: EditorSnapshot[];
  redo: EditorSnapshot[];
  current: EditorSnapshot;
  lastKey: string | null;
  lastAt: number;
  pendingSelection: SelectionEnds | null;
};

const MAX_HISTORY = 200;
const TYPING_COALESCE_MS = 700;

function selectionPoint(editor: HTMLElement, node: Node, offset: number): SelectionPoint | null {
  if (node !== editor && !editor.contains(node)) return null;
  const path: number[] = [];
  let current: Node | null = node;
  while (current && current !== editor) {
    const parent: Node | null = current.parentNode;
    if (!parent) return null;
    const index = Array.prototype.indexOf.call(parent.childNodes, current);
    if (index < 0) return null;
    path.unshift(index);
    current = parent;
  }
  return current === editor ? { path, offset } : null;
}

function nodeAtPoint(editor: HTMLElement, point: SelectionPoint): Node | null {
  let node: Node = editor;
  for (const index of point.path) {
    const next = node.childNodes[index];
    if (!next) return null;
    node = next;
  }
  return node;
}

function selectionPoints(editor: HTMLElement): SelectionEnds {
  const selection = editor.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) return { start: null, end: null };
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return { start: null, end: null };
  return {
    start: selectionPoint(editor, range.startContainer, range.startOffset),
    end: selectionPoint(editor, range.endContainer, range.endOffset),
  };
}

function captureSnapshot(editor: HTMLElement): EditorSnapshot {
  return { html: editor.innerHTML, ...selectionPoints(editor) };
}

function samePoint(a: SelectionPoint | null, b: SelectionPoint | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.offset !== b.offset || a.path.length !== b.path.length) return false;
  return a.path.every((value, index) => value === b.path[index]);
}

function sameSelection(a: SelectionEnds, b: SelectionEnds): boolean {
  return samePoint(a.start, b.start) && samePoint(a.end, b.end);
}

function restoreSnapshot(editor: HTMLElement, snapshot: EditorSnapshot) {
  if (editor.innerHTML !== snapshot.html) editor.innerHTML = snapshot.html;
  const selection = editor.ownerDocument.getSelection();
  if (!selection || !snapshot.start || !snapshot.end) return;
  const startNode = nodeAtPoint(editor, snapshot.start);
  const endNode = nodeAtPoint(editor, snapshot.end);
  if (!startNode || !endNode) return;
  const clampOffset = (node: Node, offset: number) => {
    const max = node.nodeType === 3 ? node.textContent?.length ?? 0 : node.childNodes.length;
    return Math.max(0, Math.min(offset, max));
  };
  try {
    const range = editor.ownerDocument.createRange();
    range.setStart(startNode, clampOffset(startNode, snapshot.start.offset));
    range.setEnd(endNode, clampOffset(endNode, snapshot.end.offset));
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // The restored content is authoritative; ignore a stale selection path.
  }
}

function typingCoalesceKey(inputType: string): string | null {
  if (
    inputType === 'insertText' || inputType === 'insertCompositionText' ||
    inputType === 'deleteContentBackward' ||
    inputType === 'deleteContentForward'
  ) {
    return inputType;
  }
  return null;
}

function recordHistoryEdit(
  history: EditorHistory,
  before: EditorSnapshot,
  editor: HTMLElement,
  coalesceKey: string | null = null,
) {
  const after = captureSnapshot(editor);
  if (after.html !== before.html) {
    const merged =
      coalesceKey !== null &&
      history.lastKey === coalesceKey &&
      Date.now() - history.lastAt < TYPING_COALESCE_MS &&
      history.undo.length > 0;
    if (!merged) {
      history.undo.push(before);
      if (history.undo.length > MAX_HISTORY) history.undo.shift();
    }
    history.redo = [];
  }
  history.current = after;
  history.lastKey = coalesceKey;
  history.lastAt = Date.now();
  history.pendingSelection = null;
}

export function TextEditor({
  locale,
  courseId,
  value,
  onChange,
  exhibits,
  language,
  onImportDocx,
  onNotice,
  ref,
}: {
  locale: string;
  ref?: Ref<TextEditorHandle>;
  courseId?: string;
  value: string;
  onChange: (html: string) => void;
  exhibits: Exhibit[];
  language: string;
  onImportDocx: (file: File) => Promise<{ html: string; hasWarnings: boolean } | null>;
  onNotice: (message: string) => void;
}) {
  const editorRef = useRef<HTMLDivElement | null>(null);
  const rangeRef = useRef<Range | null>(null);
  const crossedEditor = useRef(false);
  const interactionRevision = useRef(0);
  const historyRef = useRef<EditorHistory | null>(null);
  const suppressInputRef = useRef(false);
  const previousLanguageRef = useRef<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [busyDocx, setBusyDocx] = useState(false);
  const [busyImage, setBusyImage] = useState(false);
  const [viewing, setViewing] = useState<Exhibit | null>(null);
  const [fontMenuOpen, setFontMenuOpen] = useState(false);
  const [currentFont, setCurrentFont] = useState<CourseFontValue>('default');
  const [hoveredFont, setHoveredFont] = useState<CourseFontValue | null>(null);
  const fontMenuRef = useRef<HTMLDivElement | null>(null);
  const fontMenuId = useId();
  const imageTarget = useRef<HTMLImageElement | null>(null);
  const imageSelection = useRef<Range | null>(null);
  const linkTarget = useRef<HTMLElement | null>(null);
  const [pickerTrigger, setPickerTrigger] = useState<HTMLButtonElement | null>(null);
  const pickerRangeRef = useRef<Range | null>(null);
  const restorePickerSelectionRef = useRef(false);
  const [selectionKind, setSelectionKind] = useState<'none' | 'image' | 'linked-image' | 'linked-text'>('none');

  // Chromium clamps a drag to the contenteditable boundary. The resulting
  // Range alone can look identical to a deliberate selection inside one link.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const doc = editor.ownerDocument;
    let startedInside = false;
    const start = (event: PointerEvent) => {
      if (event.isPrimary) startedInside = editor.contains(event.target as Node);
    };
    const finish = (event: PointerEvent) => {
      if (!event.isPrimary) return;
      const endedInside = editor.contains(event.target as Node);
      if (startedInside || endedInside) {
        crossedEditor.current = startedInside !== endedInside;
        if (crossedEditor.current) {
          rangeRef.current = null;
          imageTarget.current = null;
          linkTarget.current = null;
          setSelectionKind('none');
        }
      }
      startedInside = false;
    };
    doc.addEventListener('pointerdown', start, true);
    doc.addEventListener('pointerup', finish, true);
    return () => {
      doc.removeEventListener('pointerdown', start, true);
      doc.removeEventListener('pointerup', finish, true);
    };
  }, []);

  useEffect(() => {
    const doc = editorRef.current?.ownerDocument ?? document;
    const sync = () => {
      const editor = editorRef.current;
      if (!editor) return;
      const selection = doc.defaultView?.getSelection() ?? null;
      if (!selection || selection.rangeCount === 0 || !selection.anchorNode || !editor.contains(selection.anchorNode)) return;
      const next = fontValueAtSelection(editor, selection);
      setCurrentFont((previous) => (previous === next ? previous : next));
      const history = historyRef.current;
      if (history && !suppressInputRef.current && !history.pendingSelection) {
        const points = selectionPoints(editor);
        if (!sameSelection(points, history.current)) {
          history.lastKey = null;
          history.lastAt = 0;
          history.current = { ...history.current, ...points };
        }
      }
    };
    doc.addEventListener('selectionchange', sync);
    return () => doc.removeEventListener('selectionchange', sync);
  }, []);

  // The picker modal moves focus into the dialog; after it closes, the selection
  // captured before opening is restored and focus returns to the trigger button.
  useEffect(() => {
    if (pickerOpen || !restorePickerSelectionRef.current) return;
    restorePickerSelectionRef.current = false;
    const editor = editorRef.current;
    const range = pickerRangeRef.current;
    const selection = editor?.ownerDocument.getSelection();
    if (!editor || !range || !selection) return;
    if (editor.contains(range.startContainer) && editor.contains(range.endContainer)) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    // Chromium moves focus back into the contenteditable when addRange targets it.
    // Refocus the trigger after the Range is restored, without scrolling, so the
    // selection stays in place while the button keeps focus.
    if (pickerTrigger?.isConnected) pickerTrigger.focus({ preventScroll: true });
  }, [pickerOpen, pickerTrigger]);

  useEffect(() => {
    if (!fontMenuOpen) return;
    const doc = editorRef.current?.ownerDocument ?? document;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFontMenuOpen(false);
    };
    const onMouseDown = (event: Event) => {
      const wrapper = fontMenuRef.current;
      const target = event.target;
      if (wrapper && target instanceof Node && !wrapper.contains(target)) setFontMenuOpen(false);
    };
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener('mousedown', onMouseDown, true);
    return () => {
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [fontMenuOpen]);

  function syncCurrentFont() {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.anchorNode || !editor.contains(selection.anchorNode)) return;
    const next = fontValueAtSelection(editor, selection);
    setCurrentFont((previous) => (previous === next ? previous : next));
  }

  function normalizeEditor(editor: HTMLElement, existing?: ReadonlySet<Element>) {
    normalizeEditorFonts(editor, existing);
    removeEmptyFontSpans(editor);
  }

  function rememberSelection() {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) rangeRef.current = selection.getRangeAt(0).cloneRange();
  }

  function resetHistory(editor: HTMLElement) {
    historyRef.current = {
      undo: [],
      redo: [],
      current: captureSnapshot(editor),
      lastKey: null,
      lastAt: 0,
      pendingSelection: null,
    };
  }

  function ensureHistory(editor: HTMLElement): EditorHistory {
    if (!historyRef.current) resetHistory(editor);
    return historyRef.current!;
  }

  function recordEdit(before: EditorSnapshot, editor: HTMLElement, coalesceKey: string | null = null) {
    recordHistoryEdit(ensureHistory(editor), before, editor, coalesceKey);
  }

  function withLearningPoint(target: TextLearningPointTarget, applyHeading: (editor: HTMLElement, heading: HTMLElement) => void) {
    const editor = editorRef.current;
    const heading = editor?.querySelectorAll('h1')[target.index];
    if (!editor || !heading) return false;
    const live = readTextLearningPoint(heading);
    if (live.code !== target.code || live.heading !== target.heading) return false;
    applyHeading(editor, heading);
    return true;
  }

  function finishLearningPointEdit(before: EditorSnapshot, editor: HTMLElement, heading: HTMLElement) {
    focusTextLearningPoint(editor, heading);
    recordEdit(before, editor);
    rememberSelection();
    onChange(editor.innerHTML);
  }

  useImperativeHandle(ref, () => ({
    locatePoint(target) {
      withLearningPoint(target, (editor, heading) => {
        focusTextLearningPoint(editor, heading);
        rememberSelection();
      });
    },
    renamePoint(target, title) {
      return withLearningPoint(target, (editor, heading) => {
        if (title === target.heading) return;
        const before = captureSnapshot(editor);
        replaceTextLearningPointTitle(heading, title);
        finishLearningPointEdit(before, editor, heading);
      });
    },
    demotePoint(target) {
      withLearningPoint(target, (editor, heading) => {
        const before = captureSnapshot(editor);
        const subheading = editor.ownerDocument.createElement('h2');
        for (const { name, value } of heading.attributes) {
          if (name !== 'data-lp') subheading.setAttribute(name, value);
        }
        subheading.append(...Array.from(heading.childNodes));
        heading.replaceWith(subheading);
        finishLearningPointEdit(before, editor, subheading);
      });
    },
  }));

  function applyHistoryStep(direction: 'undo' | 'redo') {
    const editor = editorRef.current;
    if (!editor) return;
    const history = ensureHistory(editor);
    const snapshot = direction === 'undo' ? history.undo.pop() : history.redo.pop();
    if (!snapshot) return;
    const current = captureSnapshot(editor);
    if (direction === 'undo') history.redo.push(current);
    else history.undo.push(current);
    editor.focus();
    restoreSnapshot(editor, snapshot);
    history.current = captureSnapshot(editor);
    history.lastKey = null;
    history.lastAt = 0;
    history.pendingSelection = null;
    imageTarget.current = null;
    linkTarget.current = null;
    setSelectionKind('none');
    setCurrentFont(fontValueAtSelection(editor, editor.ownerDocument.getSelection()));
    rememberSelection();
    onChange(editor.innerHTML);
  }

  function handleEditorInput(editor: HTMLElement, nativeEvent: Event) {
    if (suppressInputRef.current) return;
    const inputType = 'inputType' in nativeEvent ? (nativeEvent as InputEvent).inputType ?? '' : '';
    normalizeEditor(editor);
    const history = ensureHistory(editor);
    const before: EditorSnapshot = {
      html: history.current.html,
      start: history.pendingSelection?.start ?? history.current.start,
      end: history.pendingSelection?.end ?? history.current.end,
    };
    recordEdit(before, editor, typingCoalesceKey(inputType));
    setCurrentFont(fontValueAtSelection(editor, window.getSelection()));
    onChange(editor.innerHTML);
  }

  function handleBeforeInput(event: InputEvent) {
    const editor = editorRef.current;
    if (!editor) return;
    if (event.inputType === 'historyUndo') {
      event.preventDefault();
      applyHistoryStep('undo');
      return;
    }
    if (event.inputType === 'historyRedo') {
      event.preventDefault();
      applyHistoryStep('redo');
      return;
    }
    if (suppressInputRef.current) return;
    ensureHistory(editor).pendingSelection = selectionPoints(editor);
  }

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const onBeforeInput = (event: Event) => handleBeforeInput(event as InputEvent);
    editor.addEventListener('beforeinput', onBeforeInput);
    return () => editor.removeEventListener('beforeinput', onBeforeInput);
  });

  function applyFont(value: CourseFontValue) {
    setFontMenuOpen(false);
    setHoveredFont(null);
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    if (!selection) return;
    const current = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    let range = current && editor.contains(current.commonAncestorContainer) ? current.cloneRange() : null;
    if (!range && rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) {
      range = rangeRef.current.cloneRange();
    }
    if (!range) return;
    editor.focus();
    selection.removeAllRanges();
    selection.addRange(range);
    const active = selection.getRangeAt(0);
    const before = captureSnapshot(editor);
    suppressInputRef.current = true;
    try {
      if (active.collapsed) {
        if (!applyFontToCollapsedCaret(editor, selection, value)) {
          rememberSelection();
          return;
        }
      } else {
        const existing = new Set<Element>(Array.from(editor.querySelectorAll('font[face], span[style*="font-family"]')));
        document.execCommand('styleWithCSS', false, 'false');
        document.execCommand(
          'fontName',
          false,
          value === 'default' ? DEFAULT_FONT_COMMAND : courseFontById(value)?.family ?? '',
        );
        const afterCommand = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        const startBoundary = afterCommand ? { node: afterCommand.startContainer, offset: afterCommand.startOffset } : null;
        const endBoundary = afterCommand ? { node: afterCommand.endContainer, offset: afterCommand.endOffset } : null;
        normalizeEditor(editor, existing);
        // Moving child nodes into the normalized span can collapse Chromium's
        // live range; restore the selected text boundaries recorded right after
        // the command.
        if (startBoundary && endBoundary && editor.contains(startBoundary.node) && editor.contains(endBoundary.node)) {
          try {
            const restored = editor.ownerDocument.createRange();
            restored.setStart(startBoundary.node, startBoundary.offset);
            restored.setEnd(endBoundary.node, endBoundary.offset);
            selection.removeAllRanges();
            selection.addRange(restored);
          } catch {
            // Keep the browser's selection if the recorded boundary became invalid.
          }
        }
      }
      removeEmptyFontSpans(editor);
    } finally {
      suppressInputRef.current = false;
    }
    recordEdit(before, editor);
    setCurrentFont(value);
    rememberSelection();
    onChange(editor.innerHTML);
  }

  function updateSelectionKind() {
    const image = imageTarget.current;
    const link = linkTarget.current;
    setSelectionKind(image ? (link ? 'linked-image' : 'image') : link ? 'linked-text' : 'none');
  }

  function restoreSelection() {
    const editor = editorRef.current;
    if (!editor) return null;
    // The scroll container must stay where the user was editing instead of jumping to the editor's top.
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (selection && rangeRef.current && editor.contains(rangeRef.current.commonAncestorContainer)) {
      selection.removeAllRanges();
      selection.addRange(rangeRef.current);
    }
    return editor;
  }

  function inspectTextRange(range: Range, editor: HTMLElement): 'invalid' | HTMLElement | null {
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return 'invalid';
    const elementFor = (node: Node) => node instanceof Element ? node : node.parentElement;
    const start = elementFor(range.startContainer);
    const end = elementFor(range.endContainer);
    const selector = '[data-exhibit-id], [data-exhibit-code]';
    const startLink = start?.closest<HTMLElement>(selector);
    const endLink = end?.closest<HTMLElement>(selector);
    const contents = range.cloneContents();
    if (contents.querySelector('img,figure')) return 'invalid';
    if (startLink && startLink === endLink && editor.contains(startLink)) return startLink;
    if (startLink || endLink) return 'invalid';
    const blocks = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,div,figure';
    if (start?.closest(blocks) !== end?.closest(blocks)) return 'invalid';
    // A range can start and end in plain text while enclosing an existing link
    // or image. Wrapping it would create nested links or move the image.
    if (contents.querySelector(selector + ',' + blocks)) return 'invalid';
    return null;
  }

  function updateSelection(): 'invalid' | void {
    rememberSelection();
    // Clicking an image can leave the previous text range in the browser.
    // The explicitly clicked image takes precedence over that stale range.
    const image = imageTarget.current;
    const selection = window.getSelection();
    const currentRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const previousRange = imageSelection.current;
    const newTextSelection = Boolean(currentRange && !currentRange.collapsed && (
      !previousRange || currentRange.startContainer !== previousRange.startContainer ||
      currentRange.startOffset !== previousRange.startOffset || currentRange.endContainer !== previousRange.endContainer ||
      currentRange.endOffset !== previousRange.endOffset
    ));
    if (!crossedEditor.current && image && editorRef.current?.contains(image) && !newTextSelection) {
      linkTarget.current = image.closest<HTMLElement>('[data-exhibit-id], [data-exhibit-code]');
      updateSelectionKind();
      return;
    }
    imageTarget.current = null;
    if (crossedEditor.current || (currentRange && !currentRange.collapsed)) {
      const target = !crossedEditor.current && currentRange && editorRef.current
        ? inspectTextRange(currentRange, editorRef.current) : 'invalid';
      linkTarget.current = target === 'invalid' ? null : target;
      updateSelectionKind();
      if (target === 'invalid') {
        rangeRef.current = null;
        return 'invalid';
      }
      return;
    }
    const node = selection?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const link = element?.closest<HTMLElement>('[data-exhibit-id], [data-exhibit-code]');
    if (link && editorRef.current?.contains(link)) linkTarget.current = link;
    else if (!imageTarget.current || !editorRef.current?.contains(imageTarget.current)) linkTarget.current = null;
    updateSelectionKind();
  }

  function unlink() {
    const editor = editorRef.current;
    const target = linkTarget.current || imageTarget.current;
    if (!editor || !target || !editor.contains(target)) return;
    const before = captureSnapshot(editor);
    target.removeAttribute('data-exhibit-id');
    target.removeAttribute('data-exhibit-code');
    if (target.tagName === 'SPAN') target.replaceWith(...Array.from(target.childNodes));
    else if (target.tagName === 'FIGURE') {
      const text = document.createTextNode(target.querySelector('strong')?.textContent || '');
      target.replaceWith(text);
    }
    linkTarget.current = null;
    updateSelectionKind();
    normalizeEditor(editor);
    recordEdit(before, editor);
    onChange(editor.innerHTML);
  }

  async function uploadImage(file: File, replace: boolean) {
    const editor = editorRef.current;
    const target = imageTarget.current;
    const originalHtml = editor?.innerHTML;
    const originalInteraction = interactionRevision.current;
    const insertionRange = rangeRef.current?.cloneRange() ?? null;
    if (!editor || busyImage || !courseId) return;
    if (!file.type.startsWith('image/')) {
      onNotice(courseText(locale, 'course.textEditor.chooseImage'));
      return;
    }
    setBusyImage(true);
    try {
      const result = await uploadFileWithProgress<Asset>(`/api/backoffice/courses/${courseId}/media`, file, () => {});
      if (!result.success) { onNotice(result.errorMessage || courseText(locale, 'course.textEditor.imageUploadFailed')); return; }
      if (editor !== editorRef.current) return;
      if (editor.innerHTML !== originalHtml || interactionRevision.current !== originalInteraction) {
        onNotice(courseText(locale, 'course.textEditor.imageUploadDraftChanged'));
        return;
      }
      const src = `/api/backoffice/courses/${courseId}/media/${result.data.id}`;
      let before: EditorSnapshot | null = null;
      if (replace && target && editor.contains(target)) {
        before = captureSnapshot(editor);
        target.src = src;
        target.alt = file.name;
      } else if (!replace) {
        rangeRef.current = insertionRange;
        restoreSelection();
        before = captureSnapshot(editor);
        suppressInputRef.current = true;
        try {
          document.execCommand('insertHTML', false, `<img src="${escapeHtml(src)}" alt="${escapeHtml(file.name)}">`);
        } finally {
          suppressInputRef.current = false;
        }
      } else return;
      normalizeEditor(editor);
      if (before) recordEdit(before, editor);
      onChange(editor.innerHTML);
    } finally { setBusyImage(false); }
  }


  // A remounted editable node must reflect the draft before its first paint or blur.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const contentChanged = editor.innerHTML !== value;
    if (contentChanged) editor.innerHTML = value;
    if (contentChanged || previousLanguageRef.current !== language || !historyRef.current) {
      resetHistory(editor);
    }
    previousLanguageRef.current = language;
  }, [value, language]);

  function keepEditorSelection(event: MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
  }

  function command(name: string, argument?: string) {
    const editor = editorRef.current;
    if (!editor) return;
    const selection = window.getSelection();
    const selectionInEditor = Boolean(
      selection &&
        selection.rangeCount > 0 &&
        editor.contains(selection.getRangeAt(0).commonAncestorContainer),
    );
    editor.focus({ preventScroll: true });
    if (
      !selectionInEditor &&
      selection &&
      rangeRef.current &&
      editor.contains(rangeRef.current.commonAncestorContainer)
    ) {
      selection.removeAllRanges();
      selection.addRange(rangeRef.current);
    }
    const before = captureSnapshot(editor);
    suppressInputRef.current = true;
    try {
      document.execCommand(name, false, argument);
      normalizeEditor(editor);
    } finally {
      suppressInputRef.current = false;
    }
    recordEdit(before, editor);
    rememberSelection();
    onChange(editor.innerHTML);
  }

  function closePicker() {
    restorePickerSelectionRef.current = true;
    setPickerOpen(false);
  }

  function linkExhibit(exhibit: Exhibit) {
    restorePickerSelectionRef.current = true;
    setPickerOpen(false);
    const editor = restoreSelection();
    if (!editor) return;
    const selection = window.getSelection();
    if (!imageTarget.current && selection?.rangeCount && !selection.isCollapsed) {
      const selected = inspectTextRange(selection.getRangeAt(0), editor);
      if (selected === 'invalid') {
        onNotice(courseText(locale, 'course.textEditor.unsupportedExhibitSelection'));
        return;
      }
      linkTarget.current = selected;
    }
    const target = linkTarget.current || imageTarget.current;
    if (target && editor.contains(target)) {
      const before = captureSnapshot(editor);
      target.setAttribute('data-exhibit-id', exhibit.id);
      target.setAttribute('data-exhibit-code', exhibit.code);
      linkTarget.current = target;
      updateSelectionKind();
      normalizeEditor(editor);
      recordEdit(before, editor);
    } else {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount || !editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        onNotice(courseText(locale, 'course.textEditor.selectExhibitContent'));
        return;
      }
      const range = selection.getRangeAt(0);
      const before = captureSnapshot(editor);
      const span = document.createElement('span');
      span.dataset.exhibitId = exhibit.id;
      span.dataset.exhibitCode = exhibit.code;
      span.append(range.extractContents());
      range.insertNode(span);
      range.selectNodeContents(span);
      selection.removeAllRanges();
      selection.addRange(range);
      linkTarget.current = span;
      updateSelectionKind();
      normalizeEditor(editor);
      recordEdit(before, editor);
    }
    const selectionAfterLink = window.getSelection();
    if (selectionAfterLink?.rangeCount && editor.contains(selectionAfterLink.getRangeAt(0).commonAncestorContainer)) {
      pickerRangeRef.current = selectionAfterLink.getRangeAt(0).cloneRange();
    }
    onChange(editor.innerHTML);
  }

  async function importDocx(file: File) {
    const target = editorRef.current;
    if (!target || busyDocx) return;
    const original = target.innerHTML;
    setBusyDocx(true);
    try {
      const result = await onImportDocx(file);
      // The editor is keyed by course, lesson and language. A late conversion
      // must never overwrite a new target or changes made during the upload.
      if (!result || target !== editorRef.current) return;
      if (target.innerHTML !== original) {
        onNotice(courseText(locale, 'course.textEditor.wordImportDraftChanged'));
        return;
      }
      const before = captureSnapshot(target);
      target.innerHTML = result.html;
      normalizeEditor(target);
      recordEdit(before, target);
      setCurrentFont('default');
      setFontMenuOpen(false);
      onChange(target.innerHTML);
      onNotice(result.hasWarnings
        ? courseText(locale, 'course.textEditor.wordImportWarnings')
        : courseText(locale, 'course.textEditor.wordDocumentLoadedIntoEditor'));
    } finally {
      setBusyDocx(false);
    }
  }

  const missingLinks = Array.from(value.matchAll(/<[^>]+\bdata-exhibit-(?:id|code)=["'][^>]+>/gi)).some(([tag]) => {
    const id = /data-exhibit-id=["']([^"']+)["']/i.exec(tag)?.[1];
    const code = /data-exhibit-code=["']([^"']+)["']/i.exec(tag)?.[1];
    return !exhibits.some(item => id ? item.id === id && (!code || item.code === code) : item.code === code);
  });

  // Compute positions before filtering. Linking always writes the original ID and code.
  const choices = exhibits.map((exhibit, index) => {
    const title = exhibit.localized?.[language]?.title || exhibit.localized?.['en-GB']?.title;
    const label = [index + 1, title].filter(Boolean).join(' · ');
    return { exhibit, label };
  });
  const query = search.trim().toLowerCase();
  const filtered = choices.filter(({ label, exhibit }) =>
    label.toLowerCase().includes(query) || exhibit.code.toLowerCase().includes(query),
  );
  const viewingLabel = choices.find(({ exhibit }) => exhibit.id === viewing?.id)?.label;
  const currentFontLabel = currentFont === 'default'
    ? courseText(locale, 'course.textEditor.defaultFont')
    : courseFontById(currentFont)?.displayName ?? currentFont;
  const rationalFonts = COURSE_FONTS.filter((font) => font.group === 'rational');
  const literaryFonts = COURSE_FONTS.filter((font) => font.group === 'literary');

  function renderFontOption(id: CourseFontValue, label: string, allCaps = false) {
    const active = currentFont === id;
    const hovered = hoveredFont === id;
    return (
      <button
        key={id}
        type="button"
        data-testid={`text-editor-font-option-${id}`}
        role="menuitemradio"
        aria-checked={active}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          width: '100%',
          padding: '7px 8px',
          border: `1px solid ${active ? '#C5D5F5' : 'transparent'}`,
          borderRadius: 6,
          background: active ? '#EEF3FF' : hovered ? '#F5F8FF' : '#fff',
          cursor: 'pointer',
          textAlign: 'left',
          fontSize: 14,
          color: '#25314C',
          fontFamily: courseFontStack(id),
        }}
        onMouseDown={(event) => event.preventDefault()}
        onMouseEnter={() => setHoveredFont(id)}
        onMouseLeave={() => setHoveredFont((previous) => (previous === id ? null : previous))}
        onClick={() => applyFont(id)}
      >
        <span
          aria-hidden="true"
          style={{ width: 14, flex: '0 0 14px', color: '#2B58C8', fontFamily: COURSE_DEFAULT_FONT_STACK }}
        >
          {active ? '✓' : ''}
        </span>
        <span style={{ flex: '1 1 auto', whiteSpace: 'nowrap', fontFamily: courseFontStack(id) }}>{label}</span>
        {allCaps && (
          <span
            style={{
              flex: '0 0 auto',
              fontSize: 11,
              color: '#5A6577',
              border: '1px solid #E8EDF5',
              borderRadius: 999,
              padding: '1px 6px',
              fontFamily: COURSE_DEFAULT_FONT_STACK,
            }}
          >
            {courseText(locale, 'course.textEditor.fontAllCaps')}
          </span>
        )}
      </button>
    );
  }

  return (
    <div data-testid="text-editor-wrap">
      <div
        data-testid="text-editor-toolbar"
        className="course-ui-textToolbar"
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 2,
          display: 'flex',
          gap: 6,
          flexWrap: 'wrap',
          alignItems: 'center',
          padding: 8,
          border: '1px solid #E8EDF5',
          borderRadius: '10px 10px 0 0',
          background: '#FAFBFD',
        }}
      >
        <button
          type="button"
          data-testid="text-editor-h1"
          title={courseText(locale, 'course.textEditor.heading1RecognizedAsLearning')}
          style={{ ...buttonStyle, padding: '5px 9px', fontWeight: 700, borderColor: '#C5D5F5', color: '#2B58C8', background: '#F5F8FF' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('formatBlock', '<h1>')}
        >
          {courseText(locale, 'course.textEditor.h1Heading')}
        </button>
        <button
          type="button"
          data-testid="text-editor-h2"
          title={courseText(locale, 'course.textEditor.heading2')}
          style={{ ...buttonStyle, padding: '5px 9px' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('formatBlock', '<h2>')}
        >
          H2
        </button>
        <button
          type="button"
          data-testid="text-editor-h3"
          title={courseText(locale, 'course.textEditor.heading3')}
          style={{ ...buttonStyle, padding: '5px 9px' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('formatBlock', '<h3>')}
        >
          H3
        </button>
        <button
          type="button"
          data-testid="text-editor-p"
          title={courseText(locale, 'course.textEditor.normalParagraph')}
          style={{ ...buttonStyle, padding: '5px 9px' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('formatBlock', '<p>')}
        >
          {courseText(locale, 'course.textEditor.body')}
        </button>
        <button
          type="button"
          title={courseText(locale, 'course.textEditor.bold')}
          style={{ ...buttonStyle, padding: '5px 9px', fontWeight: 700 }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('bold')}
        >
          B
        </button>
        <button
          type="button"
          title={courseText(locale, 'course.textEditor.italic')}
          style={{ ...buttonStyle, padding: '5px 9px', fontStyle: 'italic' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('italic')}
        >
          I
        </button>
        <button
          type="button"
          title={courseText(locale, 'course.textEditor.bulletedList')}
          style={{ ...buttonStyle, padding: '5px 9px' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('insertUnorderedList')}
        >
          {courseText(locale, 'course.textEditor.list')}
        </button>
        <button
          type="button"
          title={courseText(locale, 'course.textEditor.numberedList')}
          style={{ ...buttonStyle, padding: '5px 9px' }}
          onMouseDown={keepEditorSelection}
          onClick={() => command('insertOrderedList')}
        >
          {courseText(locale, 'course.textEditor.value1List')}
        </button>
        <div ref={fontMenuRef} style={{ position: 'relative', display: 'inline-flex' }}>
          <button
            type="button"
            data-testid="text-editor-font-button"
            title={courseText(locale, 'course.textEditor.fontButtonTitle')}
            aria-haspopup="menu"
            aria-expanded={fontMenuOpen}
            aria-controls={fontMenuId}
            style={{
              ...buttonStyle,
              padding: '5px 9px',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              whiteSpace: 'nowrap',
              fontFamily: courseFontStack(currentFont),
            }}
            onMouseDown={keepEditorSelection}
            onClick={() => {
              syncCurrentFont();
              setFontMenuOpen((open) => !open);
            }}
          >
            <span>{currentFontLabel}</span>
            <svg
              aria-hidden="true"
              focusable="false"
              viewBox="0 0 12 8"
              width={11}
              height={7}
              fill="none"
              style={{ display: 'block', flex: '0 0 auto', color: '#5A6577' }}
            >
              <path
                d="M1.75 2.25 6 6.5l4.25-4.25"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {fontMenuOpen && (
            <div
              id={fontMenuId}
              role="menu"
              aria-label={courseText(locale, 'course.textEditor.font')}
              data-testid="text-editor-font-menu"
              style={{
                position: 'absolute',
                top: 'calc(100% + 4px)',
                left: 0,
                zIndex: 50,
                minWidth: 248,
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                background: '#fff',
                border: '1px solid #E8EDF5',
                borderRadius: 10,
                boxShadow: '0 6px 18px rgba(15, 23, 42, 0.10)',
                fontFamily: COURSE_DEFAULT_FONT_STACK,
              }}
            >
              {renderFontOption('default', courseText(locale, 'course.textEditor.defaultFont'))}
              <div style={{ height: 1, background: '#EEF2F7', margin: '4px 2px' }} />
              <div
                data-testid="text-editor-font-group-rational"
                style={{ fontSize: 11, fontWeight: 700, color: '#7A8699', padding: '6px 8px 2px', fontFamily: COURSE_DEFAULT_FONT_STACK }}
              >
                {courseText(locale, 'course.textEditor.fontGroupRational')}
              </div>
              {rationalFonts.map((font) => renderFontOption(font.id, font.displayName, font.allCaps))}
              <div
                data-testid="text-editor-font-group-literary"
                style={{ fontSize: 11, fontWeight: 700, color: '#7A8699', padding: '6px 8px 2px', fontFamily: COURSE_DEFAULT_FONT_STACK }}
              >
                {courseText(locale, 'course.textEditor.fontGroupLiterary')}
              </div>
              {literaryFonts.map((font) => renderFontOption(font.id, font.displayName, font.allCaps))}
            </div>
          )}
        </div>
        <button
          type="button"
          style={{ ...buttonStyle, padding: '5px 9px', color: '#2B58C8' }}
          onMouseDown={keepEditorSelection}
          onClick={(event) => {
            if (updateSelection() === 'invalid') {
              onNotice(courseText(locale, 'course.textEditor.unsupportedExhibitSelection'));
              return;
            }
            setPickerTrigger(event.currentTarget);
            pickerRangeRef.current = rangeRef.current?.cloneRange() ?? null;
            restorePickerSelectionRef.current = false;
            setSearch(''); setPickerOpen(true);
          }}
        >
          {courseText(locale, 'course.textEditor.linkExhibit')}
        </button>
        <label style={{ ...buttonStyle, padding: '5px 9px', cursor: 'pointer' }} onMouseDown={() => { rememberSelection(); imageTarget.current = null; linkTarget.current = null; updateSelectionKind(); }}>
          {courseText(locale, 'course.textEditor.insertImage')}
          <input type="file" accept="image/*" disabled={busyImage} hidden onChange={event => { const file = event.target.files?.[0]; if (file) void uploadImage(file, false); event.currentTarget.value = ''; }} />
        </label>
        {(selectionKind === 'image' || selectionKind === 'linked-image') && <label style={{ ...buttonStyle, cursor: 'pointer' }}>
          {courseText(locale, 'course.textEditor.replaceImage')}
          <input type="file" accept="image/*" disabled={busyImage} hidden onChange={event => { const file = event.target.files?.[0]; if (file) void uploadImage(file, true); event.currentTarget.value = ''; }} />
        </label>}
        {(selectionKind === 'image' || selectionKind === 'linked-image') && <button type="button" style={buttonStyle} onMouseDown={keepEditorSelection} onClick={() => {
          const editor = editorRef.current;
          const target = imageTarget.current;
          if (editor && target && editor.contains(target)) {
            const before = captureSnapshot(editor);
            target.remove();
            normalizeEditor(editor);
            recordEdit(before, editor);
            onChange(editor.innerHTML);
          }
          imageTarget.current = null; linkTarget.current = null; updateSelectionKind();
        }}>{courseText(locale, 'course.textEditor.deleteImage')}</button>}
        {(selectionKind === 'linked-image' || selectionKind === 'linked-text') && <button type="button" style={buttonStyle} onMouseDown={keepEditorSelection} onClick={() => {
          const target = linkTarget.current;
          const exhibit = exhibits.find(item => target?.dataset.exhibitId ? item.id === target.dataset.exhibitId : item.code === target?.dataset.exhibitCode);
          if (exhibit) setViewing(exhibit);
          else onNotice(courseText(locale, 'course.textEditor.exhibitUnavailable'));
        }}>{courseText(locale, 'course.textEditor.viewExhibit')}</button>}
        {(selectionKind === 'linked-image' || selectionKind === 'linked-text') && <button type="button" style={buttonStyle} onMouseDown={keepEditorSelection} onClick={unlink}>{courseText(locale, 'course.textEditor.unlinkExhibit')}</button>}
        <label style={{ ...buttonStyle, padding: '5px 9px', marginLeft: 'auto', cursor: busyDocx ? 'not-allowed' : 'pointer' }}>
          {busyDocx ? courseText(locale, 'course.textEditor.importing') : courseText(locale, 'course.textEditor.importDocx')}
          <input type="file" accept=".docx" disabled={busyDocx} style={{ display: 'none' }} onChange={(event) => { const file = event.target.files?.[0]; if (file) void importDocx(file); event.currentTarget.value = ''; }} />
        </label>
      </div>
      {missingLinks && <p role="alert" style={{ color: '#a33c15' }}>{courseText(locale, 'course.textEditor.missingExhibitLink')}</p>}
      {!value && (
        <div style={{ border: '1px solid #E8EDF5', borderTop: 0, padding: '8px 12px', fontSize: 12, color: '#5A6577', background: '#fff' }}>
          {courseText(locale, 'course.textEditor.pasteLessonFromGoogleDocs')}
        </div>
      )}
      <div
        ref={editorRef}
        data-testid="text-editor"
        className="course-ui-textEditor"
        tabIndex={0}
        contentEditable
        suppressContentEditableWarning
        onKeyDown={(event) => {
          if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
          const key = event.key.toLowerCase();
          const undo = key === 'z' && !event.shiftKey;
          const redo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey);
          if (!undo && !redo) return;
          event.preventDefault();
          applyHistoryStep(undo ? 'undo' : 'redo');
        }}
        onInput={(event) => handleEditorInput(event.currentTarget, event.nativeEvent)}
        onBlur={() => {
          const editor = editorRef.current;
          if (!editor) return;
          const history = historyRef.current;
          const beforeHtml = history?.current.html ?? editor.innerHTML;
          normalizeEditor(editor);
          if (history && editor.innerHTML !== beforeHtml) {
            recordEdit({ ...history.current, html: beforeHtml }, editor);
            setCurrentFont(fontValueAtSelection(editor, window.getSelection()));
          }
          onChange(editor.innerHTML);
        }}
        onClick={event => {
          interactionRevision.current += 1;
          const target = event.target;
          imageTarget.current = target instanceof HTMLImageElement ? target : null;
          const selection = window.getSelection();
          imageSelection.current = imageTarget.current && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
          linkTarget.current = target instanceof Element ? target.closest<HTMLElement>('[data-exhibit-id], [data-exhibit-code]') : null;
          updateSelectionKind();
          syncCurrentFont();
        }}
        onKeyUp={() => { interactionRevision.current += 1; crossedEditor.current = false; imageTarget.current = null; updateSelection(); syncCurrentFont(); }}
        onMouseUp={() => {
          if (window.getSelection()?.isCollapsed === false) {
            imageTarget.current = null;
            updateSelection();
          } else rememberSelection();
          syncCurrentFont();
        }}
        style={{ minHeight: 280, border: '1px solid #E8EDF5', borderTop: 0, borderRadius: '0 0 10px 10px', padding: 16, background: '#fff', fontSize: 14, lineHeight: 1.55, outline: 'none' }}
      />

      {viewing && <Modal title={viewingLabel ?? viewing.code} onClose={() => setViewing(null)}>
        {viewing.type === 'IMAGE' && viewing.media?.id && <img alt="" src={`/api/backoffice/courses/${courseId}/media/${viewing.media.id}`} style={{ maxWidth: '100%', height: 'auto' }} />}
        {viewing.type === 'VIDEO' && viewing.media?.id && <video controls src={`/api/backoffice/courses/${courseId}/media/${viewing.media.id}`} style={{ maxWidth: '100%' }} />}
        {viewing.type === 'MODEL3D' && <p>{viewing.media?.originalName ?? viewingLabel}</p>}
        <p>{viewing.localized?.[language]?.description}</p>
      </Modal>}
      {pickerOpen && (
        <Modal title={courseText(locale, 'course.textEditor.linkExhibit')} onClose={closePicker} returnFocusTo={pickerTrigger}>
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={courseText(locale, 'course.textEditor.searchLessonsExhibits')} style={inputStyle} />
          <div style={{ marginTop: 10, maxHeight: 360, overflow: 'auto' }}>
            {filtered.map(({ exhibit, label }) => {
              return (
                <button key={exhibit.id} type="button" onClick={() => linkExhibit(exhibit)} style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: 10, border: '1px solid #E8EDF5', borderRadius: 8, background: '#fff', marginBottom: 8, cursor: 'pointer', textAlign: 'left' }}>
                  <span>{label}</span>
                  <span style={{ fontSize: 12, color: '#5A6577' }}>{exhibitTypeLabel(locale, exhibit.type)}</span>
                </button>
              );
            })}
            {filtered.length === 0 && <p style={{ opacity: 0.65 }}>{courseText(locale, 'course.textEditor.noMatchingExhibits')}</p>}
          </div>
        </Modal>
      )}
    </div>
  );
}
