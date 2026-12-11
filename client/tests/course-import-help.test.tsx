import './support/dom'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { ImportTemplateHelp } from '../src/backoffice/pages/course-editor/ImportTemplateHelp'
import { serverText } from '../src/backoffice/lib/i18n/serverText'

afterEach(cleanup)

for (const kind of ['questions', 'readings'] as const) {
  for (const locale of ['zh-CN', 'en-GB'] as const) {
    test(kind + ' shows the accepted types and a sample on demand in ' + locale, () => {
      const { container } = render(<ImportTemplateHelp kind={kind} locale={locale}/>)
      const details = container.querySelector('details')!
      assert.equal(details.open, false)
      const toggle = details.querySelector('summary')!
      assert.match(toggle.textContent!, locale === 'zh-CN' ? /怎么填/ : /How do I/)
      fireEvent.click(toggle)
      assert.equal(details.open, true)
      assert.deepEqual(Array.from(details.querySelectorAll('ul code'), el => el.textContent),
        kind === 'questions' ? ['Knowledge', 'Application'] : ['Book', 'Article', 'Paper', 'Other'])
      for (const token of details.querySelectorAll('code')) {
        assert.equal(token.getAttribute('lang'), 'en')
        assert.equal(token.getAttribute('translate'), 'no')
      }
      assert.ok(details.querySelector('dd')?.textContent)
      if (kind === 'readings') {
        assert.match(details.textContent!, locale === 'zh-CN' ? /介绍状态空间的入门读物/ : /An introduction to state spaces/)
      }
      assert.match(details.textContent!, /Course ID.*Lesson ID/)
      assert.match(details.textContent!, locale === 'zh-CN' ? /第 3 列 Type/ : /Type in column C/)
      assert.doesNotMatch(details.textContent!, /Lesson title/i)
      fireEvent.click(toggle)
      assert.equal(details.open, false)
    })
  }
}
test('invalid question type gives the required values in Chinese', () => {
  assert.match(serverText('Type must be Knowledge or Application', 'zh-CN'), /Type.*Knowledge（知识测试）.*Application（应用测试）/)
})
