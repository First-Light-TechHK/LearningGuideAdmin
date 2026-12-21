// Syntax checks for course UI regressions. Hit testing and server acknowledgements
// are covered separately by the layout and upload tests.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const parse = (name, source) => ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true)

function has(node, matches) {
  return matches(node) || Boolean(ts.forEachChild(node, child => has(child, matches)))
}

function inTableCell(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isCallExpression(parent) && /^(ReactDOM\.)?createPortal$/.test(parent.expression.getText())) return false
    if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText() === 'td') return true
  }
  return false
}

function properties(node) {
  return new Map(node.properties.filter(ts.isPropertyAssignment).map(p =>
    [p.name.text, p.initializer]))
}

export function inspectCourseSource(name, source) {
  const file = parse(name, source)
  const issues = []
  function report(node, rule, message) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart())
    issues.push({ rule, message, name, line: line + 1, column: character + 1 })
  }
  function visit(node) {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'hint' &&
        has(node, n => ts.isIdentifier(n) && /overview/i.test(n.text)) &&
        has(node, n => ts.isNumericLiteral(n) || (ts.isTemplateLiteralToken(n) && /\/\s*\d/.test(n.text)))) {
      report(node, 'course-overview-counter', 'Use the localized overview status instead of an inline numeric limit.')
    }
    if (ts.isObjectLiteralExpression(node)) {
      const props = properties(node)
      if (props.get('position')?.text === 'absolute' && inTableCell(node)) {
        const element = ts.findAncestor(node, ts.isJsxElement)
        if (element && has(element, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === 'button')) {
          report(node, 'course-menu-clipping', 'Render floating controls outside the scrollable table using a portal.')
        }
      }
      if (props.get('pct')?.text === '100' &&
          (['saving', 'processing', 'uploading'].includes(props.get('phase')?.text) ||
           ts.findAncestor(node, n => ts.isPropertyAssignment(n) && ['onProcessing', 'onProgress'].includes(n.name.text)))) {
        report(node, 'course-upload-progress', 'Do not mark an upload complete while transferring, processing or saving.')
      }
      const error = props.get('error')
      const message = props.get('errorMessage')
      if (props.get('success')?.kind === ts.SyntaxKind.FalseKeyword &&
          error && ts.isPropertyAccessExpression(error) && error.name.text === 'error' &&
          message && ts.isPropertyAccessExpression(message) && message.expression.getText() === error.expression.getText() &&
          !props.has('failure') && !props.has('code') && !node.properties.some(ts.isSpreadAssignment)) {
        report(node, 'course-error-context', 'Forward the original API failure with its code, HTTP status and request ID.')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return issues
}

function overviewLimit(source) {
  let limit
  const file = parse('limits.ts', source)
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue
    for (const decl of statement.declarationList.declarations) {
      if (decl.name.getText() === 'OVERVIEW_LIMIT' && decl.initializer && ts.isNumericLiteral(decl.initializer)) {
        limit = Number(decl.initializer.text)
      }
    }
  }
  return limit
}

export function checkOverviewLimits(client, server) {
  const value = overviewLimit(client)
  return Number.isSafeInteger(value) && value > 0 && value === overviewLimit(server)
    ? null : 'course-overview-limit: client and server must agree on a positive OVERVIEW_LIMIT'
}

const script = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === script) {
  const root = resolve(dirname(script), '..')
  const read = path => readFileSync(join(root, path), 'utf8')
  const errors = []
  const sources = readdirSync(join(root, 'src/backoffice'), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && /(\.ts|\.tsx)$/.test(file.name))
    .map(file => relative(root, join(file.parentPath, file.name)))
    .filter(name => /course|upload/i.test(name))
  for (const name of sources) {
    for (const issue of inspectCourseSource(name, read(name))) {
      errors.push([name, issue.line, issue.column, issue.rule, issue.message].join(':'))
    }
  }
  const mismatch = checkOverviewLimits(read('src/backoffice/pages/course-editor/drafts/infoValidation.ts'),
    read('../server/src/commerce-courses/course-overview.ts'))
  if (mismatch) errors.push(mismatch)
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  } else console.log('Course UI checks passed for', sources.length, 'files and the overview limit.')
}
