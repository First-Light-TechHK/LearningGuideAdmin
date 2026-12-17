import { useLayoutEffect, useRef, useState } from 'react'
import { exportLiveCourse } from './courseExport'

type Outcome = Awaited<ReturnType<typeof exportLiveCourse>>

/** Bind both polling and the download side effect to the initiating screen. */
export function useCourseExport(scope: string) {
  const active = useRef<AbortController | null>(null)
  const [job, setJob] = useState<{ scope: string; id: string } | null>(null)
  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [scope])

  async function run(id: string, complete: (result: Outcome) => void) {
    if (active.current) return
    const owner = new AbortController()
    active.current = owner
    setJob({ scope, id })
    try {
      const result = await exportLiveCourse(id, owner.signal)
      if (owner.signal.aborted || result.kind === 'cancelled') return
      if (result.kind === 'ready') window.location.assign(result.download)
      complete(result)
    } finally {
      if (owner === active.current) {
        active.current = null
        setJob(null)
      }
    }
  }
  return { run, exportingId: job?.scope === scope ? job.id : null }
}
