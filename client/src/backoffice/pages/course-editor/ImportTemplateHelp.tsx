import { L } from './shared-utils';

// Literal values in the downloaded templates, and the cited book used in the example.
const KNOWLEDGE_TYPE = 'Knowledge';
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
    ? [[KNOWLEDGE_TYPE, L(locale, '知识测试', 'knowledge test')], ['Application', L(locale, '应用测试', 'application test')]]
    : [[BOOK_TYPE, L(locale, '图书', 'book')], ['Article', L(locale, '文章', 'article')], ['Paper', L(locale, '论文', 'paper')], ['Other', L(locale, '其他', 'other')]];
  const example = questions
    ? [
        [TYPE_HEADER, <TemplateToken>{KNOWLEDGE_TYPE}</TemplateToken>],
        ['Question', L(locale, '谁主持编纂了《资治通鉴》？', 'Who led the compilation of the Zizhi Tongjian?')],
        ['Reference answer', L(locale, '司马光。', 'Sima Guang.')],
      ] as const
    : [
        [TYPE_HEADER, <TemplateToken>{BOOK_TYPE}</TemplateToken>],
        ['Title', <cite lang="en">{EXAMPLE_BOOK_TITLE}</cite>],
        ['Author', 'Garfinkel, Shevtsov, Guo'],
        ['Why we recommend it', L(locale, '介绍状态空间的入门读物。', 'An introduction to state spaces.')],
      ] as const;

  return (
    <details style={{ maxWidth: '100%', alignSelf: 'center', minWidth: 0 }}>
      <summary style={{ cursor: 'pointer', color: 'var(--primary, #2548a4)', fontWeight: 600, padding: '6px 4px' }}>
        <span aria-hidden="true">ⓘ </span>{L(locale, '类型怎么填？', 'How do I fill in Type?')}
      </summary>
      <div style={{ maxWidth: '32rem', padding: '8px 12px', borderInlineStart: '2px solid currentColor', marginBlock: 6, lineHeight: 1.5 }}>
        <strong>{L(locale, '类型列可填值', 'Accepted Type values')}</strong>
        <ul style={{ paddingInlineStart: 18, marginBlock: 4 }}>
          {types.map(([value, label]) => <li key={value}><TemplateToken>{value}</TemplateToken> · {label}</li>)}
        </ul>
        <p>
          {L(locale, '每行都保留课程和课时编号（', 'Keep ')}<TemplateToken>{COURSE_ID_HEADER}</TemplateToken>
          {L(locale, ' 和 ', ' and ')}<TemplateToken>{LESSON_ID_HEADER}</TemplateToken>
          {L(locale, '），从第 3 列 ', ' on every row. Start with ')}<TemplateToken>{TYPE_HEADER}</TemplateToken>
          {L(locale, '（类型）开始填写。', ' in column C. ')}
          {questions
            ? L(locale, '同一课时有多道题时，复制该课时的行，每行填一题。每个课时最多一道应用题。', 'Copy the lesson row for each additional question. Each lesson can have at most one Application question.')
            : L(locale, '第 4 列填写阅读材料名称。同一课时有多条阅读时，复制该课时的行，每行填一条。', 'Enter the reading’s name in Title. For more readings, copy the lesson row and fill in one reading per row.')}
        </p>
        <strong>{L(locale, '一行填写示例', 'Example row')}</strong>
        <dl style={{ marginBlock: 4 }}>
          {example.map(([column, value]) => <div key={column}><dt style={{ display: 'inline', fontWeight: 600 }}><TemplateToken>{column}</TemplateToken></dt>{' · '}<dd style={{ display: 'inline', margin: 0 }}>{value}</dd></div>)}
        </dl>
      </div>
    </details>
  );
}
