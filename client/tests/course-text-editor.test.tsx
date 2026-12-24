import './support/dom'

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { TextEditor } from '../src/backoffice/pages/course-editor/TextEditor'

afterEach(cleanup)

test('TextEditor toolbar sticks to the top, labels H1 and Body clearly, and preserves selection on click', () => {
  const changes: string[] = []
  const commands: Array<{ name: string; arg: string | undefined }> = []
  const originalExec = document.execCommand
  document.execCommand = ((name: string, _ui?: boolean, arg?: string) => {
    commands.push({ name, arg })
    const editor = screen.getByTestId('text-editor')
    if (name === 'formatBlock' && arg === '<h1>') {
      editor.innerHTML = '<h1>Learning point title</h1>'
    } else if (name === 'formatBlock' && arg === '<p>') {
      editor.innerHTML = '<p>Learning point title</p>'
    }
    return true
  }) as typeof document.execCommand

  try {
    render(
      <TextEditor
        locale="zh-CN"
        value="<p>Learning point title</p>"
        onChange={(html) => changes.push(html)}
        exhibits={[]}
        language="zh-CN"
        onImportDocx={async () => null}
        onNotice={() => {}}
      />,
    )

    const toolbar = screen.getByTestId('text-editor-toolbar')
    assert.equal(toolbar.style.position, 'sticky')
    assert.equal(toolbar.style.top, '0px')

    const h1Button = screen.getByTestId('text-editor-h1')
    const pButton = screen.getByTestId('text-editor-p')
    assert.match(h1Button.textContent ?? '', /H1 一级标题/)
    assert.match(pButton.textContent ?? '', /正文/)
    assert.ok(screen.getByRole('button', { name: '• 列表' }))
    assert.ok(screen.getByRole('button', { name: '1. 列表' }))

    // mousedown on formatting buttons must call preventDefault so the editor keeps focus & selection.
    const mouseDownNotCancelled = fireEvent.mouseDown(h1Button)
    assert.equal(mouseDownNotCancelled, false, 'mousedown on H1 button should preventDefault to keep editor selection')

    fireEvent.click(h1Button)
    assert.deepEqual(commands[0], { name: 'formatBlock', arg: '<h1>' })
    assert.equal(changes.at(-1), '<h1>Learning point title</h1>')

    const pDownNotCancelled = fireEvent.mouseDown(pButton)
    assert.equal(pDownNotCancelled, false, 'mousedown on Body button should preventDefault to keep editor selection')
    fireEvent.click(pButton)
    assert.deepEqual(commands[1], { name: 'formatBlock', arg: '<p>' })
    assert.equal(changes.at(-1), '<p>Learning point title</p>')
  } finally {
    document.execCommand = originalExec
  }
})

test('TextEditor uses clear English heading labels under en-GB locale', () => {
  render(
    <TextEditor
      locale="en-GB"
      value=""
      onChange={() => {}}
      exhibits={[]}
      language="en-GB"
      onImportDocx={async () => null}
      onNotice={() => {}}
    />,
  )

  assert.match(screen.getByTestId('text-editor-h1').textContent ?? '', /H1 Heading/)
  assert.match(screen.getByTestId('text-editor-p').textContent ?? '', /Body/)
  assert.ok(screen.getByRole('button', { name: '• List' }))
  assert.ok(screen.getByRole('button', { name: '1. List' }))
})

test('links and unlinks a selected image without removing the image', () => {
  const changes: string[] = []
  render(<TextEditor locale="en-GB" courseId="course" language="en-GB"
    value={'<p><img src="/api/backoffice/courses/course/media/picture" alt="Picture"></p>'}
    exhibits={[{id:'exhibit-1',code:'E001',type:'IMAGE',media:null,thumbnail:null,localized:{'en-GB':{title:'Diagram'}}}]}
    onChange={html => changes.push(html)} onImportDocx={async () => null} onNotice={() => {}} />)
  const editor = screen.getByTestId('text-editor')
  fireEvent.click(editor.querySelector('img')!)
  fireEvent.click(screen.getByRole('button', {name:'Link exhibit'}))
  fireEvent.click(screen.getByRole('button', {name:/Diagram/}))
  assert.match(changes.at(-1) ?? '', /data-exhibit-id="exhibit-1"/)
  fireEvent.click(screen.getByRole('button', {name:'Unlink exhibit'}))
  assert.doesNotMatch(changes.at(-1) ?? '', /data-exhibit-/)
  assert.match(changes.at(-1) ?? '', /<img /)
})

test('restores editor focus without scrolling after toolbar commands, exhibit linking and picker cancel', () => {
  const originalExec = document.execCommand
  const originalFocus = HTMLElement.prototype.focus
  const focusCalls: Array<{ target: HTMLElement; preventScroll: boolean | undefined }> = []
  document.execCommand = (() => true) as typeof document.execCommand
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    focusCalls.push({ target: this, preventScroll: options?.preventScroll })
    return originalFocus.call(this, options)
  }
  try {
    render(
      <TextEditor
        locale="en-GB"
        courseId="course"
        language="en-GB"
        value={'<p><img src="/api/backoffice/courses/course/media/picture" alt="Picture"></p>'}
        exhibits={[{ id: 'exhibit-1', code: 'E001', type: 'IMAGE', media: null, thumbnail: null, localized: { 'en-GB': { title: 'Diagram' } } }]}
        onChange={() => {}}
        onImportDocx={async () => null}
        onNotice={() => {}}
      />,
    )
    const editor = screen.getByTestId('text-editor')
    const editorFocusCalls = () => focusCalls.filter((call) => call.target === editor)
    const linkButton = screen.getByRole('button', { name: 'Link exhibit' })

    fireEvent.click(screen.getByTestId('text-editor-h1'))
    assert.equal(editorFocusCalls().length, 1)
    assert.equal(editorFocusCalls()[0].preventScroll, true, 'toolbar commands must focus the editor without scrolling')

    fireEvent.click(editor.querySelector('img')!)
    fireEvent.click(linkButton)
    fireEvent.click(screen.getByRole('button', { name: /Diagram/ }))
    assert.equal(screen.queryByRole('dialog'), null)
    assert.ok(editorFocusCalls().length >= 2, 'linking must return focus to the editor while restoring the selection')
    assert.ok(
      editorFocusCalls().every((call) => call.preventScroll === true),
      'linking an exhibit must restore focus without scrolling',
    )
    assert.equal(document.activeElement, linkButton, 'closing the picker returns focus to its trigger button')

    // Reopening the picker on the linked image and dismissing it with Escape
    // returns focus to the trigger button without scrolling or collapsing the selection.
    fireEvent.click(editor.querySelector('img')!)
    fireEvent.click(linkButton)
    assert.equal(screen.getByRole('dialog').contains(document.activeElement), true)
    const beforeCancel = editorFocusCalls().length
    fireEvent.keyDown(document, { key: 'Escape' })
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(document.activeElement, linkButton, 'cancelling the picker returns focus to the Link exhibit button')
    assert.equal(editorFocusCalls().length, beforeCancel, 'cancelling the picker must not re-focus the editor')
    const triggerFocusCalls = focusCalls.filter((call) => call.target === linkButton)
    assert.ok(triggerFocusCalls.length >= 1, 'cancelling the picker must focus the trigger button')
    assert.equal(triggerFocusCalls.at(-1)?.preventScroll, true, 'cancelling the picker must return focus without scrolling')
  } finally {
    HTMLElement.prototype.focus = originalFocus
    document.execCommand = originalExec
  }
})

test('cancelling the exhibit picker keeps the selected text and does not move the caret to the top', () => {
  const originalFocus = HTMLElement.prototype.focus
  const originalAddRange = Selection.prototype.addRange
  const focusCalls: Array<{ target: HTMLElement; preventScroll: boolean | undefined }> = []
  const order: Array<{ kind: 'focus' | 'addRange'; target?: HTMLElement }> = []
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    focusCalls.push({ target: this, preventScroll: options?.preventScroll })
    order.push({ kind: 'focus', target: this })
    return originalFocus.call(this, options)
  }
  Selection.prototype.addRange = function (this: Selection, range: Range) {
    originalAddRange.call(this, range)
    order.push({ kind: 'addRange' })
  }
  try {
    const value = '<h1>Lesson title</h1><p>First paragraph.</p><p>Middle phrase here.</p>'
    render(
      <TextEditor
        locale="en-GB"
        courseId="course"
        language="en-GB"
        value={value}
        exhibits={[{ id: 'exhibit-1', code: 'E001', type: 'VIDEO', media: null, thumbnail: null, localized: { 'en-GB': { title: 'Video' } } }]}
        onChange={() => {}}
        onImportDocx={async () => null}
        onNotice={() => {}}
      />,
    )
    const editor = screen.getByTestId('text-editor')
    const textNode = editor.querySelectorAll('p')[1].firstChild as Text
    editor.focus({ preventScroll: true })
    const range = document.createRange()
    range.setStart(textNode, 7)
    range.setEnd(textNode, 13)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    assert.equal(selection.toString(), 'phrase')

    const linkButton = screen.getByRole('button', { name: 'Link exhibit' })
    fireEvent.click(linkButton)
    assert.ok(screen.getByRole('dialog'))
    fireEvent.keyDown(document, { key: 'Escape' })
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(document.activeElement, linkButton, 'focus must return to the trigger button instead of the editor')
    assert.equal(editor.innerHTML, value, 'cancelling the picker must not edit the lesson text')
    const restored = window.getSelection()!
    assert.equal(restored.rangeCount, 1)
    const restoredRange = restored.getRangeAt(0)
    assert.equal(restoredRange.toString(), 'phrase')
    assert.equal(restoredRange.startContainer, textNode)
    assert.equal(restoredRange.startOffset, 7)
    assert.equal(restoredRange.endContainer, textNode)
    assert.equal(restoredRange.endOffset, 13)
    assert.equal(editor.querySelector('h1')!.contains(restoredRange.startContainer), false, 'the selection must not collapse into the first heading')
    assert.equal(focusCalls.filter((call) => call.target === linkButton).at(-1)?.preventScroll, true, 'the trigger must regain focus without scrolling')
    const lastAddRange = order.map((entry) => entry.kind).lastIndexOf('addRange')
    assert.ok(lastAddRange >= 0, 'the cached range must be restored to the selection')
    assert.ok(
      order.slice(lastAddRange + 1).some((entry) => entry.kind === 'focus' && entry.target === linkButton),
      'the trigger must regain focus after the range is restored, because Chromium moves focus into the contenteditable on addRange',
    )
  } finally {
    HTMLElement.prototype.focus = originalFocus
    Selection.prototype.addRange = originalAddRange
  }
})

test('shows conversion warnings after loading a Word draft and never claims a clean import', async () => {
  const notices: string[] = []
  const { container } = render(<TextEditor locale="zh-CN" value="<p>Original</p>" language="zh-CN" exhibits={[]}
    onChange={() => {}} onImportDocx={async () => ({ html: '<p>Imported</p>', hasWarnings: true })}
    onNotice={notice => notices.push(notice)} />)
  fireEvent.change(container.querySelector('input[accept=".docx"]')!, { target: { files: [new File([], 'input.docx')] } })
  await screen.findByText('Imported')
  assert.equal(notices.length, 1)
  assert.match(notices[0], /图片和排版/)
})
