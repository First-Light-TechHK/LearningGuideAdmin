import { courseText } from '../../lib/i18n/courseText';

// Literal values in the downloaded templates, and the cited book used in the example.
const KNOWLEDGE_TYPE = 'Knowledge';
const MARKING_CRITERIA_COLUMN = 'Marking criteria';
const BOOK_TYPE = 'Book';
const EXAMPLE_BOOK_TITLE = 'Modeling Life';
const COURSE_ID_HEADER = 'Course ID';
const LESSON_ID_HEADER = 'Lesson ID';
const TYPE_HEADER = 'Type';

function TemplateToken({ children }: { children: string }) {
  return <code lang="en" translate="no">{children}</code>;
}

export function ImportTemplateHelp({ locale, kind }: { locale: string; kind: 'questions' | 'readings' }) {
  const questions = kind === 'questions';
  const types = questions
    ? [[KNOWLEDGE_TYPE, courseText(locale, 'course.importHelp.knowledgeTest')], ['Application', courseText(locale, 'course.importHelp.applicationTest')]]
    : [[BOOK_TYPE, courseText(locale, 'course.importHelp.book')], ['Article', courseText(locale, 'course.importHelp.article')], ['Paper', courseText(locale, 'course.importHelp.paper')], ['Other', courseText(locale, 'course.importHelp.other')]];
  const example = questions
    ? [
        [TYPE_HEADER, <TemplateToken key="knowledge">{KNOWLEDGE_TYPE}</TemplateToken>],
        ['Question', courseText(locale, 'course.importHelp.whoLedCompilationZizhiTongjian')],
        ['Reference answer', courseText(locale, 'course.importHelp.simaGuang')],
      ] as const
    : [
        [TYPE_HEADER, <TemplateToken key="book">{BOOK_TYPE}</TemplateToken>],
        ['Title', <cite key="title" lang="en">{EXAMPLE_BOOK_TITLE}</cite>],
        ['Author', 'Garfinkel, Shevtsov, Guo'],
        ['Why we recommend it', courseText(locale, 'course.importHelp.introductionStateSpaces')],
      ] as const;

  return (
    <details style={{ maxWidth: '100%', alignSelf: 'center', minWidth: 0 }}>
      <summary style={{ cursor: 'pointer', color: 'var(--primary, #2548a4)', fontWeight: 600, padding: '6px 4px' }}>
        <span aria-hidden="true">ⓘ </span>{courseText(locale, 'course.importHelp.howDoIFillIn')}
      </summary>
      <div style={{ maxWidth: '32rem', padding: '8px 12px', borderInlineStart: '2px solid currentColor', marginBlock: 6, lineHeight: 1.5 }}>
        <strong>{courseText(locale, 'course.importHelp.acceptedTypeValues')}</strong>
        <ul style={{ paddingInlineStart: 18, marginBlock: 4 }}>
          {types.map(([value, label]) => <li key={value}><TemplateToken>{value}</TemplateToken> · {label}</li>)}
        </ul>
        <p>
          {courseText(locale, 'course.importHelp.keep')}<TemplateToken>{COURSE_ID_HEADER}</TemplateToken>
          {courseText(locale, 'course.importHelp.and')}<TemplateToken>{LESSON_ID_HEADER}</TemplateToken>
          {courseText(locale, 'course.importHelp.onEveryRowStartWith')}<TemplateToken>{TYPE_HEADER}</TemplateToken>
          {courseText(locale, 'course.importHelp.inColumnC')}
          {questions
            ? courseText(locale, 'course.importHelp.copyLessonRowEachAdditional')
            : courseText(locale, 'course.importHelp.enterReadingsNameInTitle')}
        </p>
        {questions && <p><TemplateToken>{MARKING_CRITERIA_COLUMN}</TemplateToken> · {courseText(locale, 'course.importHelp.marking')}</p>}
        <strong>{courseText(locale, 'course.importHelp.exampleRow')}</strong>
        <dl style={{ marginBlock: 4 }}>
          {example.map(([column, value]) => <div key={column}><dt style={{ display: 'inline', fontWeight: 600 }}><TemplateToken>{column}</TemplateToken></dt>{' · '}<dd style={{ display: 'inline', margin: 0 }}>{value}</dd></div>)}
        </dl>
      </div>
    </details>
  );
}
