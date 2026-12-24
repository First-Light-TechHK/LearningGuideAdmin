import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { TextEditor } from '../src/backoffice/pages/course-editor/TextEditor'
import { COURSE_FONTS, normalizeEditorFonts, removeEmptyFontSpans } from '../src/backoffice/lib/courseFonts'

afterEach(cleanup)

function setCaret(node: Text, offset = 0) {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function selectText(node: Text, start: number, end: number) {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

test('normalizes generated font markup into data-font spans without touching input', () => {
  const editor = document.createElement('div')
  editor.innerHTML =
    '<p>Hello <font face="Albert Sans">world</font>!</p>' +
    '<p data-font="jost"><font face="__lg_default_font__">reset</font></p>' +
    '<p><span style="font-family: \'Libre Baskerville\';">serif</span></p>'
  normalizeEditorFonts(editor)
  assert.equal(
    editor.innerHTML,
    '<p>Hello <span data-font="albert-sans">world</span>!</p>' +
      '<p data-font="jost"><span data-font="default">reset</span></p>' +
      '<p><span data-font="libre-baskerville">serif</span></p>',
  )
})

test('normalize uses the whitelist and keeps other attributes and exhibit links intact', () => {
  const editor = document.createElement('div')
  editor.innerHTML =
    '<p><span data-exhibit-id="e1" data-exhibit-code="E001"><font face="Jost">linked</font></span> tail</p>' +
    '<p><font face="Comic Sans MS">unsupported</font></p>' +
    '<p><span data-font="albert-sans"><font face="Jost">whole</font></span> after</p>' +
    '<p><span data-font="jost"><font face="Jost">same</font></span></p>' +
    '<p data-font="castoro-titling">block <font face="__lg_default_font__">clear</font></p>'
  normalizeEditorFonts(editor)
  assert.equal(
    editor.innerHTML,
    '<p><span data-exhibit-id="e1" data-exhibit-code="E001"><span data-font="jost">linked</span></span> tail</p>' +
      '<p><font face="Comic Sans MS">unsupported</font></p>' +
      '<p><span data-font="jost">whole</span> after</p>' +
      '<p><span data-font="jost">same</span></p>' +
      '<p data-font="castoro-titling">block <span data-font="default">clear</span></p>',
  )
})

test('normalize overrides older data-font spans inside the newly selected range', () => {
  const editor = document.createElement('div')
  editor.innerHTML =
    '<p>Before <font face="Albert Sans">Alpha <span data-font="jost">Beta</span> Gamma</font> after.</p>' +
    '<p><font face="__lg_default_font__">One <span data-font="albert-sans">Two</span></font></p>' +
    '<p data-font="jost"><font face="Libre Baskerville">Whole <span data-font="castoro-titling">para</span></font></p>'
  normalizeEditorFonts(editor)
  assert.equal(
    editor.innerHTML,
    '<p>Before <span data-font="albert-sans">Alpha Beta Gamma</span> after.</p>' +
      '<p>One Two</p>' +
      '<p data-font="jost"><span data-font="libre-baskerville">Whole para</span></p>',
  )
})

test('normalize leaves font nodes that existed before the command alone', () => {
  const editor = document.createElement('div')
  editor.innerHTML = '<p><font face="Jost">old</font> <font face="Albert Sans">new</font></p>'
  const old = editor.querySelector('font')!
  normalizeEditorFonts(editor, new Set([old]))
  assert.equal(
    editor.innerHTML,
    '<p><font face="Jost">old</font> <span data-font="albert-sans">new</span></p>',
  )
})

test('the font control opens a non-native menu with previews, groups and checked state', () => {
  render(
    <TextEditor
      locale="en-GB"
      value="<p>Hello world</p>"
      onChange={() => {}}
      exhibits={[]}
      language="en-GB"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )
  const button = screen.getByTestId('text-editor-font-button')
  assert.match(button.textContent ?? '', /Default font/)
  assert.equal(button.getAttribute('aria-haspopup'), 'menu')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(fireEvent.mouseDown(button), false)

  fireEvent.click(button)
  const menu = screen.getByTestId('text-editor-font-menu')
  assert.equal(menu.getAttribute('role'), 'menu')
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(screen.getByTestId('text-editor-font-option-default').getAttribute('aria-checked'), 'true')
  for (const font of COURSE_FONTS) {
    const option = screen.getByTestId(`text-editor-font-option-${font.id}`)
    assert.equal(option.getAttribute('role'), 'menuitemradio')
    assert.equal(option.getAttribute('aria-checked'), 'false')
    assert.match(option.style.fontFamily, new RegExp(font.family.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(screen.getByTestId('text-editor-font-option-default').style.fontFamily, /^Inter/)
  assert.match(menu.textContent ?? '', /Rational/)
  assert.match(menu.textContent ?? '', /Literary/)
  assert.match(menu.textContent ?? '', /All caps/)
  assert.equal(fireEvent.mouseDown(screen.getByTestId('text-editor-font-option-jost')), false)

  fireEvent.keyDown(document, { key: 'Escape' })
  assert.equal(screen.queryByTestId('text-editor-font-menu'), null)
  assert.equal(button.getAttribute('aria-expanded'), 'false')

  fireEvent.click(button)
  assert.ok(screen.getByTestId('text-editor-font-menu'))
  fireEvent.mouseDown(document.body)
  assert.equal(screen.queryByTestId('text-editor-font-menu'), null)
})

test('the font control uses Chinese copy and collapses menu after choosing an option', () => {
  const changes: string[] = []
  render(
    <TextEditor
      locale="zh-CN"
      value="<p>你好世界</p>"
      onChange={(html) => changes.push(html)}
      exhibits={[]}
      language="zh-CN"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )
  const button = screen.getByTestId('text-editor-font-button')
  assert.match(button.textContent ?? '', /默认字体/)
  fireEvent.click(button)
  const menu = screen.getByTestId('text-editor-font-menu')
  assert.match(menu.textContent ?? '', /理性/)
  assert.match(menu.textContent ?? '', /文艺/)
  assert.match(menu.textContent ?? '', /全大写/)
  fireEvent.click(screen.getByTestId('text-editor-font-option-default'))
  assert.equal(screen.queryByTestId('text-editor-font-menu'), null)
  assert.equal(changes.length, 0)
})

test('a collapsed cursor applies a font to its block and clears it to default', () => {
  const changes: string[] = []
  const { container } = render(
    <TextEditor
      locale="en-GB"
      value="<p>Hello world</p>"
      onChange={(html) => changes.push(html)}
      exhibits={[]}
      language="en-GB"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )
  const editor = screen.getByTestId('text-editor')
  const text = editor.querySelector('p')!.firstChild as Text
  setCaret(text, 3)
  fireEvent.click(screen.getByTestId('text-editor-font-button'))
  fireEvent.click(screen.getByTestId('text-editor-font-option-jost'))
  assert.equal(editor.innerHTML, '<p data-font="jost">Hello world</p>')
  assert.equal(changes.at(-1), '<p data-font="jost">Hello world</p>')
  assert.match(screen.getByTestId('text-editor-font-button').textContent ?? '', /Jost/)

  fireEvent.click(screen.getByTestId('text-editor-font-button'))
  assert.equal(screen.getByTestId('text-editor-font-option-jost').getAttribute('aria-checked'), 'true')
  fireEvent.click(screen.getByTestId('text-editor-font-option-default'))
  assert.equal(editor.innerHTML, '<p>Hello world</p>')
  assert.ok(container)
})

test('a collapsed cursor inside an inline font span changes that span', () => {
  render(
    <TextEditor
      locale="en-GB"
      value={'<p><span data-font="jost">Hello</span> world</p>'}
      onChange={() => {}}
      exhibits={[]}
      language="en-GB"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )
  const editor = screen.getByTestId('text-editor')
  const text = editor.querySelector('span')!.firstChild as Text
  setCaret(text, 2)
  fireEvent.click(screen.getByTestId('text-editor-font-button'))
  fireEvent.click(screen.getByTestId('text-editor-font-option-albert-sans'))
  assert.equal(editor.innerHTML, '<p><span data-font="albert-sans">Hello</span> world</p>')

  const updated = editor.querySelector('span')!.firstChild as Text
  setCaret(updated, 2)
  fireEvent.click(screen.getByTestId('text-editor-font-button'))
  fireEvent.click(screen.getByTestId('text-editor-font-option-default'))
  assert.equal(editor.innerHTML, '<p><span data-font="default">Hello</span> world</p>')
})

test('empty data-font wrappers are removed while meaningful wrappers stay', () => {
  const editor = document.createElement('div')
  editor.innerHTML =
    '<p><span data-font="jost"></span>Hello</p>' +
    '<p><span data-font="jost"><span data-font="albert-sans"></span></span>tail</p>' +
    '<p><span data-font="jost"> </span>space</p>' +
    '<p><span data-font="jost"><br></span>break</p>' +
    '<p><span data-font="jost"><img src="x.png"></span></p>' +
    '<p><span data-font="jost" class="keep"></span>attr</p>' +
    '<p><span data-font="albert-sans">text</span></p>' +
    '<p><font face="Jost"></font>bare</p>'
  removeEmptyFontSpans(editor)
  normalizeEditorFonts(editor)
  removeEmptyFontSpans(editor)
  assert.equal(
    editor.innerHTML,
    '<p>Hello</p>' +
      '<p>tail</p>' +
      '<p><span data-font="jost"> </span>space</p>' +
      '<p><span data-font="jost"><br></span>break</p>' +
      '<p><span data-font="jost"><img src="x.png"></span></p>' +
      '<p><span data-font="jost" class="keep"></span>attr</p>' +
      '<p><span data-font="albert-sans">text</span></p>' +
      '<p>bare</p>',
  )
})

test('editor input normalizes whitelisted font markup and drops empty font spans', () => {
  const changes: string[] = []
  render(
    <TextEditor
      locale="en-GB"
      value="<p>Hello world</p>"
      onChange={(html) => changes.push(html)}
      exhibits={[]}
      language="en-GB"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )
  const editor = screen.getByTestId('text-editor')
  editor.innerHTML = '<p><span data-font="jost"></span>Hello <font face="Jost">world</font></p>'
  fireEvent.input(editor)
  assert.equal(editor.innerHTML, '<p>Hello <span data-font="jost">world</span></p>')
  assert.equal(changes.at(-1), '<p>Hello <span data-font="jost">world</span></p>')
})

test('a selected range is wrapped through fontName and normalized to data-font', () => {
  const changes: string[] = []
  const originalExec = document.execCommand
  document.execCommand = ((name: string, _ui?: boolean, argument?: string) => {
    if (name === 'styleWithCSS') return true
    if (name === 'fontName') {
      const selection = window.getSelection()
      if (!selection || !selection.rangeCount) return false
      const range = selection.getRangeAt(0)
      const font = document.createElement('font')
      font.setAttribute('face', String(argument))
      font.append(range.extractContents())
      range.insertNode(font)
      range.selectNodeContents(font)
      selection.removeAllRanges()
      selection.addRange(range)
      return true
    }
    return false
  }) as typeof document.execCommand
  try {
    render(
      <TextEditor
        locale="en-GB"
        value="<p>Before target after</p>"
        onChange={(html) => changes.push(html)}
        exhibits={[]}
        language="en-GB"
        onImportDocx={async () => null}
        onNotice={() => {}}
      />,
    )
    const editor = screen.getByTestId('text-editor')
    const text = editor.querySelector('p')!.firstChild as Text
    selectText(text, 7, 13)
    fireEvent.click(screen.getByTestId('text-editor-font-button'))
    fireEvent.click(screen.getByTestId('text-editor-font-option-albert-sans'))
    assert.equal(editor.innerHTML, '<p>Before <span data-font="albert-sans">target</span> after</p>')
    assert.equal(changes.at(-1), '<p>Before <span data-font="albert-sans">target</span> after</p>')
    assert.match(screen.getByTestId('text-editor-font-button').textContent ?? '', /Albert Sans/)
  } finally {
    document.execCommand = originalExec
  }
})
