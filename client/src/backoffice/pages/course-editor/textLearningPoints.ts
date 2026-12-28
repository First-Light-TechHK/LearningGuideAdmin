export type TextLearningPoint = { heading: string; code: string | null };

type HeadingTextRun = { node: Text | HTMLBRElement; text: string };

function* headingTextRuns(node: Node): Iterable<HeadingTextRun> {
  if (node instanceof Text) {
    yield { node, text: node.data };
  } else if (node instanceof HTMLBRElement) {
    yield { node, text: ' ' };
  } else if (node.nodeName !== 'SCRIPT' && node.nodeName !== 'STYLE') {
    for (const child of node.childNodes) yield* headingTextRuns(child);
  }
}

export function readTextLearningPoint(heading: HTMLElement): TextLearningPoint {
  return {
    heading: Array.from(headingTextRuns(heading), ({ text }) => text).join('').replace(/\s+/g, ' ').trim(),
    code: heading.getAttribute('data-lp')?.trim() || null,
  };
}

/** Read the same H1s as the editor without inserting the draft into the page. */
export function parseTextLearningPoints(html: string): TextLearningPoint[] {
  const template = document.createElement('template');
  template.innerHTML = html;
  return Array.from(template.content.querySelectorAll('h1'), readTextLearningPoint);
}

export function textLearningPointLabel(position: string, title: string): { label: string; positionBadge?: string } {
  const authored = /^(\d+(?:\.\d+)*)(?:[.、](?!\d)\s*|\s+)(?=\S)/u.exec(title)?.[1];
  if (title === position || authored === position) return { label: title };
  // A different section number may be authored meaning, such as "3.14 radians".
  // Show the current ordinal in a separate slot instead of prepending it to that title.
  if (authored?.includes('.')) return { label: title, positionBadge: position };
  return { label: position + ' ' + title };
}

/** Replace only the changed text range so the H1 and unchanged inline runs keep their markup. */
export function replaceTextLearningPointTitle(heading: HTMLElement, title: string) {
  const runs = [...headingTextRuns(heading)];
  const previous = runs.map(({ text }) => text).join('');
  let start = 0;
  while (start < previous.length && previous[start] === title[start]) start += 1;
  let oldEnd = previous.length;
  let newEnd = title.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === title[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  let insertion = title.slice(start, newEnd);
  let offset = 0;
  for (const { node, text } of runs) {
    const from = Math.max(0, start - offset);
    const to = Math.min(text.length, oldEnd - offset);
    offset += text.length;
    if (from > to || (from === to && oldEnd !== start)) continue;

    if (node instanceof Text) {
      node.data = text.slice(0, from) + insertion + text.slice(to);
    } else if (from < to) {
      node.replaceWith(insertion);
    } else if (insertion) {
      if (from === 0) node.before(insertion);
      else node.after(insertion);
    }
    insertion = '';
  }
  if (insertion) heading.append(insertion);
}

export function focusTextLearningPoint(editor: HTMLElement, heading: HTMLElement) {
  heading.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  editor.focus({ preventScroll: true });
  const range = editor.ownerDocument.createRange();
  range.selectNodeContents(heading);
  const selection = editor.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
