import { courseText } from '../../lib/i18n/courseText';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

import type { Exhibit } from '../../contracts/course';
type Asset = { id: string };
import { uploadFileWithProgress } from '../../lib/upload';
import { Modal } from './shared';
import { buttonStyle, exhibitTypeLabel, inputStyle } from './shared-utils';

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

export function TextEditor({
  locale,
  courseId,
  value,
  onChange,
  exhibits,
  language,
  onImportDocx,
  onNotice,
}: {
  locale: string;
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [busyDocx, setBusyDocx] = useState(false);
  const [busyImage, setBusyImage] = useState(false);
  const [viewing, setViewing] = useState<Exhibit | null>(null);
  const imageTarget = useRef<HTMLImageElement | null>(null);
  const imageSelection = useRef<Range | null>(null);
  const linkTarget = useRef<HTMLElement | null>(null);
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
    const target = linkTarget.current || imageTarget.current;
    if (!target || !editorRef.current?.contains(target)) return;
    target.removeAttribute('data-exhibit-id');
    target.removeAttribute('data-exhibit-code');
    if (target.tagName === 'SPAN') target.replaceWith(...Array.from(target.childNodes));
    else if (target.tagName === 'FIGURE') {
      const text = document.createTextNode(target.querySelector('strong')?.textContent || '');
      target.replaceWith(text);
    }
    linkTarget.current = null;
    updateSelectionKind();
    onChange(editorRef.current.innerHTML);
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
      if (replace && target && editor.contains(target)) {
        target.src = src;
        target.alt = file.name;
      } else if (!replace) {
        rangeRef.current = insertionRange;
        restoreSelection();
        document.execCommand('insertHTML', false, `<img src="${escapeHtml(src)}" alt="${escapeHtml(file.name)}">`);
      } else return;
      onChange(editor.innerHTML);
    } finally { setBusyImage(false); }
  }


  // A remounted editable node must reflect the draft before its first paint or blur.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.innerHTML !== value) editor.innerHTML = value;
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
    document.execCommand(name, false, argument);
    rememberSelection();
    onChange(editor.innerHTML);
  }

  function rememberSelection() {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) rangeRef.current = selection.getRangeAt(0).cloneRange();
  }

  function linkExhibit(exhibit: Exhibit) {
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
      target.setAttribute('data-exhibit-id', exhibit.id);
      target.setAttribute('data-exhibit-code', exhibit.code);
      linkTarget.current = target;
      updateSelectionKind();
    } else {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount || !editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        onNotice(courseText(locale, 'course.textEditor.selectExhibitContent'));
        return;
      }
      const range = selection.getRangeAt(0);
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
      target.innerHTML = result.html;
      onChange(result.html);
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
        <button
          type="button"
          style={{ ...buttonStyle, padding: '5px 9px', color: '#2B58C8' }}
          onMouseDown={keepEditorSelection}
          onClick={() => {
            if (updateSelection() === 'invalid') {
              onNotice(courseText(locale, 'course.textEditor.unsupportedExhibitSelection'));
              return;
            }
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
          const target = imageTarget.current;
          if (target && editorRef.current?.contains(target)) { target.remove(); onChange(editorRef.current.innerHTML); }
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
        onInput={(event) => onChange(event.currentTarget.innerHTML)}
        onBlur={() => onChange(editorRef.current?.innerHTML ?? '')}
        onClick={event => {
          interactionRevision.current += 1;
          const target = event.target;
          imageTarget.current = target instanceof HTMLImageElement ? target : null;
          const selection = window.getSelection();
          imageSelection.current = imageTarget.current && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
          linkTarget.current = target instanceof Element ? target.closest<HTMLElement>('[data-exhibit-id], [data-exhibit-code]') : null;
          updateSelectionKind();
        }}
        onKeyUp={() => { interactionRevision.current += 1; crossedEditor.current = false; imageTarget.current = null; updateSelection(); }}
        onMouseUp={() => {
          if (window.getSelection()?.isCollapsed === false) {
            imageTarget.current = null;
            updateSelection();
          } else rememberSelection();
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
        <Modal title={courseText(locale, 'course.textEditor.linkExhibit')} onClose={() => setPickerOpen(false)}>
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
