import katex from 'katex'

export function formulaError(value: string) {
  if (!value.trim() || value.length > 2000 || /[$<>]|\\[()[\]]/.test(value.replaceAll('\\\\', ''))) return 'source'
  try {
    katex.renderToString(value, { displayMode: true, throwOnError: true, trust: false, maxExpand: 100 })
    return ''
  } catch (error) { return String(error) }
}

// KaTeX also accepts unmatched ordinary parentheses and ungrouped powers.
export function reviewReason(body: string) {
  if (/\${1,2}[^$]+\${1,2}[^$]*\${1,2}[^$]+\${1,2}/.test(body)) return 'formulaMultiple'
  let depth = 0
  for (const char of body) {
    if (char === '(') depth++
    if (char === ')' && --depth < 0) return 'formulaParentheses'
  }
  if (depth) return 'formulaParentheses'
  if (/\/\s*(?:\d+|[a-z])\s*[a-z(\\]/i.test(body)) return 'formulaDenominator'
  if (/(?:^|[$=(+−-])\s*[-−]\s*\w+\s*\^/.test(body)) return 'formulaSign'
  if (/\^\s*(?:\d{2}|[-−])/.test(body)) return 'formulaExponent'
  for (const matrix of body.matchAll(/\\begin\{([bp]?matrix)\}([\s\S]*?)\\end\{\1\}/g)) {
    const widths = matrix[2].split(/\\\\/).filter(row => row.trim()).map(row => row.split('&').length)
    if (new Set(widths).size > 1) return 'formulaColumns'
  }
  return undefined
}

export function repairFormula(source: string) {
  const raw = source.trim()
  const pair = [['$$', '$$'], ['$', '$'], ['\\(', '\\)'], ['\\[', '\\]']]
    .find(([left,right]) => raw.startsWith(left) && raw.endsWith(right))
  const body = pair ? raw.slice(pair[0].length, -pair[1].length).trim() : source
  if (pair && (!/[=^_+*/\\]|^\w$|^\d+(\.\d+)?$/.test(body) || /[a-z]{3,}\s+[a-z]{2,}/i.test(body))) return source
  const next = body.replace(/\\begin\{([bp]?matrix)\}[\s\S]*?\\end\{\1\}/g,
    matrix => matrix.replace(/(\b[A-Za-z]\(t\)[ \t]*)\\(?=[ \t]*\r?\n[ \t]*[A-Za-z]\(t\))/g, '$1\\\\'))
  return next === source || reviewReason(next) || formulaError(next) ? source : next
}
