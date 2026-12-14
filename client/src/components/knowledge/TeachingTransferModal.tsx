import { useState } from 'react'
import { Modal } from '../ui'
import { teachingSheetNames, type TeachingSheetKind } from '../../api/teachingCards'
import { useKText } from './i18n'
import { TeachingTransferProgress, TeachingTransferSection, TeachingTransferStep } from './TeachingTransferStep'
import { TeachingSheetImport } from './TeachingSheetImportModal'
import { TeachingDownload } from './TeachingDownloadModal'
import './TeachingTransferModal.css'

const kinds = Object.keys(teachingSheetNames) as TeachingSheetKind[]

type Props = {
  mode: 'import' | 'download'
  courseId: string
  courseTitle: React.ReactNode
  canCreate: boolean
  legacyCount: number
  entriesFor: (kind: TeachingSheetKind) => { id: string; title: string }[]
  close: () => void
  saved: (close?: boolean) => void
}

export function TeachingTransferModal({ mode, courseId, courseTitle, canCreate, legacyCount, entriesFor, close, saved }: Props) {
  const { text } = useKText()
  const t = (key: string) => text('batchTeaching.' + key)
  const [step, setStep] = useState(0)
  const [checked, setChecked] = useState<TeachingSheetKind[]>([])
  const selected = kinds.filter(kind => checked.includes(kind))
  const [busy, setBusy] = useState(false)
  const importing = mode === 'import'
  const stages = importing
    ? ['stepType', 'stepFile', 'stepImportConfirm']
    : ['stepType', 'stepEntries', 'stepDownloadConfirm']
  const content = {
    courseId,
    stage: step === 2 ? 'confirm' as const : 'prepare' as const,
    busy,
    setBusy,
    back: () => setStep(current => current - 1),
    confirm: () => setStep(2),
    close,
  }

  return <Modal open centered width={600} title={t(importing ? 'importTitle' : 'downloadTitle')} footer={null}
    keyboard={!busy} closable={!busy} maskClosable={false} onCancel={() => { if (!busy) close() }}>
    <TeachingTransferProgress labels={stages.map(t)} step={step} />
    <p className="teaching-transfer-course"><strong>{courseTitle}</strong> {t('savedWorkspace')}{step > 0 && <> / {selected.map(kind => t('kind.' + kind)).join(' · ')}</>}</p>
    {step === 0 && <TeachingTransferStep close={close} action={() => setStep(1)} disabled={!selected.length} label={t('stepNext')}>
      <TeachingTransferSection title={t('entryType')}>
        <fieldset className="teaching-transfer-kinds" aria-label={t('entryType')}>
          {kinds.map(option => <label key={option}>
            <input type="checkbox" name="teaching-transfer-kind" aria-label={t('kind.' + option)} value={option} checked={selected.includes(option)}
              onChange={event => setChecked(current => event.target.checked ? [...current, option] : current.filter(kind => kind !== option))} />
            {t('kind.' + option)}
            <small>{t('excelFormat')}</small>
          </label>)}
        </fieldset>
        {!importing && legacyCount > 0 && selected.includes('misunderstanding') &&
          <p className="teaching-transfer-muted">{text('batchTeaching.legacySkipped', { count: legacyCount })}</p>}
      </TeachingTransferSection>
    </TeachingTransferStep>}
    {!!selected.length && <div key={selected.join(':')} hidden={step === 0}>
      {importing ? <TeachingSheetImport {...content} kinds={selected} canCreate={canCreate} saved={saved} /> :
        <TeachingDownload {...content} groups={selected.map(kind => ({ kind, entries: entriesFor(kind) }))} />}
    </div>}
  </Modal>
}
