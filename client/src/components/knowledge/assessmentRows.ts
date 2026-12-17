import type { PageNode } from '../../api/knowledge'

type Tags = NonNullable<PageNode['sectionTags']>

export function assessmentRows(content: string, tags: Tags) {
  const questions: { number: string; lines: string[] }[] = []
  let current: typeof questions[number] | undefined
  let fence = ''
  for (const line of content.split(/\r?\n/)) {
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    if (delimiter) {
      if (!fence) fence = delimiter[1]
      else if (delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = ''
    }
    const match = !fence && /^(?:\*\*)?([QAC])(\d+)\s*:\s*(.*)$/.exec(line)
    if (!match) current?.lines.push(line)
    else {
      current = match[1] === 'Q' ? { number: match[2], lines: [match[3]] } : undefined
      if (current) questions.push(current)
    }
  }
  const rows = questions.map(({ number, lines }) => ({
    number, title: lines.join('\n').normalize('NFC').replace(/\*\*/g, '').replace(/\s+/g, ' ').replace(/ +([,，。！？])/g, '$1').trim(),
  }))
  return rows.map(row => {
    const keys = Object.keys(tags).filter(k => k.startsWith('application:') && tags[k][0] === row.title)
    return { ...row, key: keys[0], ids: tags[keys[0]]?.slice(1) ?? [],
      invalid: !row.title || keys.length > 1 || rows.some(other => other !== row && (other.title === row.title || other.number === row.number)) }
  })
}
