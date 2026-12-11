import { App, Button } from '../ui'
import { SyncOutlined } from '@ant-design/icons'
import { useKnowledgeStore } from '../../stores/knowledgeStore'
import { useWorkspaceAccess } from '../../backoffice/lib/workspaceAccessState'
import { useKText } from './i18n'

export function SyncButtons() {
  const { canCreate } = useWorkspaceAccess()
  const { message } = App.useApp()
  const { text } = useKText()
  const syncing = useKnowledgeStore((s) => s.syncing)
  const refresh = useKnowledgeStore((s) => s.refreshCourseCatalogue)

  const refreshCatalogue = async () => {
    if (useKnowledgeStore.getState().syncing) return
    try {
      const { courseCreated, updated } = await refresh()
      const changes = []
      if (courseCreated) changes.push(text('sync.courseCreated', { n: courseCreated }))
      if (updated) changes.push(text('sync.titleUpdated', { n: updated }))
      if (changes.length) {
        message.success(text('sync.done', { detail: changes.join(text('listSeparator')) }))
      } else if (useKnowledgeStore.getState().externalCourses.some(course => course.courseStatus !== 'offline')) {
        message.success(text('sync.catalogueRefreshed'))
      } else {
        message.info(text('sync.catalogueEmpty'))
      }
    } catch {
      message.error(text('sync.catalogueFailed'))
    }
  }

  if (!canCreate) return null

  return <Button block type="primary" icon={<SyncOutlined />} loading={syncing}
    onClick={() => void refreshCatalogue()}>{text('sync.button')}</Button>
}
