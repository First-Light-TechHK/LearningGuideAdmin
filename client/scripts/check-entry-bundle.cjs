// Count every initial JS dependency, including modulepreloads, once per URL.
// The former eager build measured 4,725,072 bytes and 1,474,656 after gzip.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { gzipSync } = require('node:zlib')
const dist = path.join(__dirname, '..', 'dist')
const markup = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const entries = new Set(Array.from(markup.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g), m => m[1]))
assert.ok(entries.size, 'No JS entry in the production HTML')
const files = fs.readdirSync(path.join(dist, 'assets'))
for (const name of ['KnowledgeSystem', 'Sidebar', 'CourseEditorPage', 'HelpDeskPage']) {
  const chunk = files.find(file => file.startsWith(name + '-') && file.endsWith('.js'))
  assert.ok(chunk, name + ' must remain split from the application shell')
  assert.ok(!entries.has('/assets/' + chunk), name + ' should only load when its route is used')
}
const bodies = [...entries].map(file => fs.readFileSync(path.join(dist, file)))
const bytes = bodies.reduce((sum, body) => sum + body.length, 0)
const gzip = bodies.reduce((sum, body) => sum + gzipSync(body).length, 0)
console.log(JSON.stringify({ files: entries.size, bytes, gzip }))
assert.ok(gzip < 1474656, 'Initial JS transfer regressed to the former all-routes bundle')
