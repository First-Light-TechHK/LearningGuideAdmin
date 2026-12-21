import './support/dom'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { boRequest } from '../src/backoffice/lib/api'
import type { LessonVideoSegment } from '../src/backoffice/lib/lessonVideoList'
import { LessonVideoList } from '../src/backoffice/pages/course-editor/LessonVideoList'

for (const scenario of ['missing', 'weak', 'stale']) {
  const stale = scenario === 'stale'
  const name = stale
    ? 'COURSE_STALE keeps the uploaded asset until an explicit retry reads the new course and video list'
    : 'two queued video bindings use the committed course revision with a ' + scenario + ' ETag'
  test(name, async () => {
    const courseId = crypto.randomUUID()
    const base = '/api/backoffice/courses/' + courseId
    const endpoint = base + '/lessons/lesson/video-segments'
    const originalXhr = Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest')!
    const originalFetch = globalThis.fetch
    let revision = 0, sessions = 0, transfers = 0, completions = 0, reloads = 0, commits = 0
    let listReads = 0
    let segments: LessonVideoSegment[] = []
    const bindings: Array<[string | null, string]> = []
    const ok = (data: unknown, draft = false) => Response.json({ success: true, data }, {
      headers: draft && scenario === 'weak' ? { etag: 'W/"r' + revision + '"' } : {},
    })
    class ChunkRequest {
      upload = {}
      status = 200
      responseText = JSON.stringify({ success: true, data: {} })
      onload!: () => void
      onloadend!: () => void
      open() {}
      send() { transfers++; this.onload(); this.onloadend() }
    }
    Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: ChunkRequest })
    globalThis.fetch = async (url, options) => {
      const path = String(url)
      if (path === base) return ok({ id: courseId, revision }, true)
      if (path === base + '/media/session') return ok({ sessionId: 'upload-' + ++sessions, chunkSize: 64 })
      if (path === base + '/media/sessions/upload-' + sessions + '/complete') {
        completions++
        // A concurrent title edit advances the course only. It must not be
        // confused with a video-list edit or trigger a second byte transfer.
        if (stale) revision = 1
        return ok({ id: 'asset-' + sessions })
      }
      const videoRevision = 'list-' + commits
      if (path === endpoint + '?language=en-GB') {
        listReads++
        return ok({ videoRevision, segments })
      }
      if (path === endpoint && options?.method === 'PUT') {
        const sent = new Headers(options.headers).get('if-match')
        const body = JSON.parse(String(options.body))
        bindings.push([sent, body.expectedVideoRevision])
        if (sent !== '"r' + revision + '"') {
          return Response.json({ success: false, error: { code: 'COURSE_STALE' } }, { status: 409 })
        }
        if (body.expectedVideoRevision !== videoRevision) {
          return Response.json({ success: false, error: { code: 'LESSON_VIDEO_STALE' } }, { status: 409 })
        }
        segments = body.segments.map((part: Partial<LessonVideoSegment>, index: number) => ({
          ...part, id: part.id ?? 'segment-' + index, durationSeconds: 2,
        }))
        revision++
        commits++
        return ok({ courseId, revision, videoRevision: 'list-' + commits, segments }, true)
      }
      throw new Error('Unexpected request ' + path)
    }
    try {
      await boRequest(base)
      render(<MemoryRouter><LessonVideoList courseId={courseId} lessonId="lesson" lessonCode="L001"
        language="en-GB" locale="en-GB" disabled={false} onChange={() => {}}
        onReload={async () => { reloads++; return (await boRequest(base)).success }} /></MemoryRouter>)
      const input = screen.getByTestId('add-lesson-videos') as HTMLInputElement
      await waitFor(() => assert.equal(input.disabled, false))
      const files = (stale ? ['a.mp4'] : ['a.mp4', 'b.mp4']).map(name => new File(['abcd'], name, { type: 'video/mp4' }))
      fireEvent.change(input, { target: { files } })
      await waitFor(() => assert.equal(input.disabled, false))
      if (stale) {
        assert.match(screen.getByTestId('lesson-video-upload').textContent ?? '', /COURSE_STALE/)
        assert.deepEqual(bindings, [['"r0"', 'list-0']])
        assert.deepEqual([reloads, commits], [0, 0])
        const before = listReads
        fireEvent.click(screen.getByRole('button', { name: /Retry saving to lesson/i }))
        await waitFor(() => assert.equal(input.disabled, false))
        assert.deepEqual(bindings, [['"r0"', 'list-0'], ['"r1"', 'list-0']])
        assert.ok(listReads > before && reloads > 0, 'Retry must reconcile both versions')
      } else {
        assert.deepEqual(bindings, [['"r0"', 'list-0'], ['"r1"', 'list-1']])
      }
      assert.deepEqual(segments.map(part => part.assetId), stale ? ['asset-1'] : ['asset-1', 'asset-2'])
      assert.deepEqual([sessions, transfers, completions, commits], Array(4).fill(files.length))
      assert.equal(screen.getAllByTestId('lesson-video-row').length, files.length)
      assert.equal(screen.queryByTestId('lesson-video-upload'), null)
    } finally {
      cleanup()
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'XMLHttpRequest', originalXhr)
    }
  })
}
