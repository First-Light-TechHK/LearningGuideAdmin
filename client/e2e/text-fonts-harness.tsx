import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { TextEditor } from '../src/backoffice/pages/course-editor/TextEditor';
import { PreviewRichText } from '../src/backoffice/pages/PreviewRichText';

const root = createRoot(document.getElementById('root')!);
const exhibits = [
  { id: 'e1', code: 'E001', type: 'IMAGE', media: null, thumbnail: null, localized: { 'en-GB': { title: 'Diagram' }, 'zh-CN': { title: '图示' } } },
  { id: 'e2', code: 'E002', type: 'VIDEO', media: null, thumbnail: null, localized: { 'en-GB': { title: 'Video' }, 'zh-CN': { title: '视频' } } },
];

const DEFAULT_HTML =
  '<h1 data-lp="T1">Learning point title</h1>' +
  '<p>Default paragraph with <strong>bold</strong> and <em>italic</em>.</p>';

export function App({ locale, initial }: { locale: string; initial?: string }) {
  const [html, setHtml] = useState(initial ?? DEFAULT_HTML);
  return (
    <div style={{ maxWidth: 1120, margin: '0 auto', padding: '20px 24px 40px' }}>
      <TextEditor
        locale={locale}
        language={locale}
        courseId="course"
        value={html}
        onChange={(value) => {
          Object.assign(window, { savedHtml: value });
          setHtml(value);
        }}
        exhibits={exhibits}
        onImportDocx={async () => null}
        onNotice={(message) => {
          const w = window as Window & { notices?: string[] };
          (w.notices ??= []).push(message);
        }}
      />
    </div>
  );
}

let revision = 0;
Object.assign(window, {
  mount: (locale: string, initial?: string) =>
    flushSync(() => root.render(<App key={++revision} locale={locale} initial={initial} />)),
});

if (location.pathname === '/preview') {
  root.render(
    <PreviewRichText
      courseId="course"
      token="test"
      language="en-GB"
      content={{
        id: 'text',
        type: 'text',
        html:
          '<h1><span data-font="albert-sans">Preview heading</span></h1>' +
          '<p>Default <span data-font="jost">Jost text</span> and ' +
          '<span data-font="castoro-titling">Castoro</span> and ' +
          '<span data-font="libre-baskerville">Libre</span> and ' +
          '<span data-font="default">reset</span>.</p>',
        nodes: [],
      }}
    />,
  );
}
