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
