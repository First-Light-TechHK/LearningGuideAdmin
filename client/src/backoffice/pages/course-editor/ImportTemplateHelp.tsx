import { L } from './shared-utils';

export function ImportTemplateHelp({ locale, kind }: { locale: string; kind: 'questions' | 'readings' }) {
  const questions = kind === 'questions';
  const types = questions
    ? [['Knowledge', L(locale, '知识测试', 'knowledge test')], ['Application', L(locale, '应用测试', 'application test')]]
    : [['Book', L(locale, '图书', 'book')], ['Article', L(locale, '文章', 'article')], ['Paper', L(locale, '论文', 'paper')], ['Other', L(locale, '其他', 'other')]];
  const example = questions
    ? [['Type', 'Knowledge'], ['Question', L(locale, '谁主持编纂了《资治通鉴》？', 'Who led the compilation of the Zizhi Tongjian?')], ['Reference answer', L(locale, '司马光。', 'Sima Guang.')]]
    : [['Type', 'Book'], ['Title', 'Modeling Life'], ['Author', 'Garfinkel, Shevtsov, Guo'], ['Why we recommend it', 'An introduction to state spaces.']];

  return (
    <details style={{ maxWidth: '100%', alignSelf: 'center', minWidth: 0 }}>
      <summary style={{ cursor: 'pointer', color: 'var(--primary, #2548a4)', fontWeight: 600, padding: '6px 4px' }}>
        <span aria-hidden="true">ⓘ </span>{L(locale, '类型怎么填？', 'How do I fill in Type?')}
      </summary>
      <div style={{ maxWidth: '32rem', padding: '8px 12px', borderInlineStart: '2px solid currentColor', marginBlock: 6, lineHeight: 1.5 }}>
        <strong>{L(locale, 'Type 可填值', 'Accepted Type values')}</strong>
        <ul style={{ paddingInlineStart: 18, marginBlock: 4 }}>
          {types.map(([value, label]) => <li key={value}><code>{value}</code> · {label}</li>)}
        </ul>
        <p>{L(locale, '保留模板带出的课程和课时信息。每行填写一项，Type 填上方对应的单词。', 'Keep the course and lesson details from the template. Use one row per item and enter the matching word in Type.')}</p>
        <strong>{L(locale, '一行填写示例', 'Example row')}</strong>
        <dl style={{ marginBlock: 4 }}>
          {example.map(([column, value]) => <div key={column}><dt style={{ display: 'inline', fontWeight: 600 }}>{column}</dt>{' · '}<dd style={{ display: 'inline', margin: 0 }}>{value}</dd></div>)}
        </dl>
      </div>
    </details>
  );
}
