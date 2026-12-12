import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

type Finding = { kind: string; file: string; line: number; text: string };
const { compareCatalogues, inspectSource, newFindings } = createRequire(import.meta.url)('../scripts/i18n-audit.cjs') as {
  compareCatalogues(en: string | undefined, zh: string | undefined): { counts: number[]; issues: Array<{kind: string; path: string}> };
  inspectSource(file: string, value: string): { findings: Finding[]; unresolved: unknown[]; references: Array<{key: string; direct: boolean; file: string; line: number}> };
  newFindings(current: Finding[], previous: Finding[]): Finding[];
};

test('catalogue audit detects missing, added, duplicate, mistyped, blank and interpolated messages', () => {
  const english = '{"scope":{"missing":"Value","duplicate":"a","duplicate":"b","array":["x",true],"blank":"Hello","tell":"From {name} to {date}"}}';
  const chinese = '{"scope":{"extra":"多","duplicate":"乙","array":["例","不同类型"],"blank":"","tell":"由 {name} 发出"}}';
  const result = compareCatalogues(english, chinese);
  assert.deepEqual(result.counts, [6, 6]);
  assert.deepEqual(result.issues.map(({ kind, path }) => [kind, path]), [
    ['duplicate key', 'scope.duplicate'],
    ['missing key', 'scope.missing'],
    ['type mismatch', 'scope.array.1'],
    ['blank message', 'scope.blank'],
    ['placeholder mismatch', 'scope.tell'],
    ['missing key', 'scope.extra'],
  ]);
  assert.deepEqual(compareCatalogues('{"say":"{title} by {name}"}', '{"say":"{name}：{title}"}').issues, []);
  assert.equal(compareCatalogues(undefined, '{"hello":"你好"}').issues[0].kind, 'missing key');
});

test('the source audit follows JSX text, accessibility, and current-language formatting sinks', () => {
  const file = 'components/Example.tsx';
  const input = `
    export const Panel = () => <section aria-description="English instruction">
      {show && "English condition"}<p>{descriptor ?? "English fallback"}</p>{status.state}
      {locale === "zh-CN" ? "保存" : "Save"}
      <p>{labels.error}</p><span>{now.toLocaleString()}</span>
      <a href="/example">Learning Guide</a><input placeholder="name@example.com" />
    </section>;
    const request = () => setError(response.error.message);
  `;
  const results = inspectSource(file,input).findings;
  assert.deepEqual(results.filter(issue => issue.kind === 'direct UI literal').map(issue => issue.text), [
    'English instruction', 'English condition', 'English fallback',
  ]);
  assert.ok(results.some(issue => issue.kind === 'ambient locale formatter'));
  assert.ok(results.some(issue => issue.kind === 'possible raw error' && issue.text.startsWith('setError')));
  assert.ok(results.some(issue => issue.kind === 'possible raw code label'));
  assert.ok(results.some(issue => issue.kind === 'paired UI copy'));
});

test('the regression gate compares instances without binding them to line numbers', () => {
  const file = 'app/Panel.tsx';
  const previous = inspectSource(file, 'const a = <p>Legacy text</p>;').findings;
  const current = inspectSource(file, '\n\nconst a = <><p>Legacy text</p><p>Legacy text</p><p>New text</p></>;').findings;
  assert.deepEqual(newFindings(current, previous).map(issue => issue.text), ['Legacy text','New text']);
});


test('new concatenated prose, template prose and direct raw error paths are blocked', () => {
  const expressions = [
    '<button>{"Delete " + name}</button>',
    '<button>{`Delete ${name}`}</button>',
    '<p>{error.message}</p>',
    '<p>{body.error?.message}</p>',
  ];
  const findings = expressions.flatMap(input => inspectSource('app/Panel.tsx', input).findings);
  assert.equal(newFindings(findings, []).length, 4);
  const localized = inspectSource('app/Panel.tsx', '<p>{t(locale, "delete", {name})}</p>').findings;
  assert.deepEqual(newFindings(localized, []), []);
});

const { readLocales, catalogueIndex, auditPackages } = createRequire(import.meta.url)('../scripts/catalogue-audit.cjs');

test('the locale registry accepts a third locale and refuses ambiguous or executable definitions', () => {
  const source = 'export const LOCALES = ["en-GB","zh-CN","fr-FR"] as const; export const DEFAULT_LOCALE = "fr-FR";';
  const config = readLocales('config.ts', source);
  assert.deepEqual(config.locales, ['en-GB', 'zh-CN', 'fr-FR']);
  assert.equal(config.defaultLocale, 'fr-FR');
  for (const alternative of ['[]', '["fr-FR", "fr-FR"]', '["en-GB"]', '[""]', 'compute()', '[']) {
    assert.throws(() => readLocales('config.ts', source.replace(/\[.*?\]/, alternative)), /config.ts/);
  }
});

test('each language and namespace needs a declared, imported, valid raw JSON file without fallback', () => {
  const config = { directory: 'messages', locales: ['en-GB', 'zh-CN', 'fr-FR'], defaultLocale: 'fr-FR' };
  const files = config.locales.map(locale => 'messages/' + locale + '.json');
  const imports = new Map(files.map(file => [file, [{ file: 'lib/i18n/messages.ts', line: 1 }]]));
  const data = new Map(files.map(file => [file, '{"hello":"{name}","list":[]}']));
  const deleted = config.locales.map(locale => 'messages/nested/' + locale + '.json');
  const index = catalogueIndex(config, files, deleted, imports);
  const packages = auditPackages(config, index, file => data.get(file), compareCatalogues, new Map());
  const main = packages.find(item => item.name === 'messages/{locale}.json');
  assert.deepEqual(main.issues, []);
  assert.deepEqual(main.counts, [1, 1, 1]);
  assert.equal(main.leaves.filter(item => item.usage === 'unresolved').length, 3);
  const lost = packages.find(item => item.name === 'messages/nested/{locale}.json');
  assert.equal(lost.issues.filter(item => item.kind === 'missing catalogue').length, 3);
  imports.delete(files[1]);
  data.set(files[1], '{"hello":"{not-valid}"}');
  const broken = catalogueIndex(config, [files[0], files[1], 'messages/es-ES.json'], [], imports);
  assert.equal(broken.issues[0].kind, 'undeclared locale');
  const [result] = auditPackages(config, broken, file => data.get(file), compareCatalogues, new Map());
  for (const kind of ['missing catalogue', 'unimported catalogue', 'invalid placeholder']) {
    assert.ok(result.issues.some(item => item.kind === kind), kind);
  }
});

test('paired inline copy is counted per occurrence and moving lines cannot conceal new copy', () => {
  const file = 'basic-components/Banner.tsx';
  const call = "L(locale, '继续', 'Continue')";
  const previous = inspectSource(file, call).findings;
  const current = inspectSource(file, '\n' + call + ';' + call + ';const banner = <div>New copy</div>').findings;
  assert.deepEqual(newFindings(current, previous).map(item => item.kind), ['paired inline call', 'direct UI literal']);
});

test('direct static t calls must resolve, while computed keys remain unverified', () => {
  const inspected = inspectSource('components/Label.tsx', `
    import {t} from '../lib/i18n/messages';
    t(locale, 'bad.key');
    t(locale, dynamicKey);
  `);
  assert.equal(inspected.unresolved.length, 1);
  const [{key, ...site}] = inspected.references;
  const config = { directory: 'messages', locales: ['fr-FR'], defaultLocale: 'fr-FR' };
  const file = 'messages/fr-FR.json';
  const index = catalogueIndex(config, [file], [], new Map([[file, [{file: 'messages.ts', line: 1}]]]));
  const references = new Map([['messages/{locale}.json', new Map([[key, [site]]])]]);
  const [result] = auditPackages(config, index, () => '{"good":{"key":"Bonjour"}}', compareCatalogues, references);
  assert.deepEqual(result.issues.map(item => item.kind), ['missing literal key']);
});

test('course dictionary calls participate in the static catalogue lookup check', () => {
  const input = "courseText(locale, 'course.preview.title'); courseText(locale, key);";
  const result = inspectSource('src/backoffice/pages/CoursePreviewPage.tsx', input);
  assert.deepEqual(result.references.map(({ key }) => key), ['course.preview.title']);
  assert.equal(result.unresolved.length, 1);
});

test('course lookup reports misspelled keys and missing arguments even when both dictionaries agree', () => {
  const config = { directory: 'messages', locales: ['en-GB', 'zh-CN'], defaultLocale: 'en-GB' };
  const files = config.locales.map(locale => 'messages/' + locale + '.json');
  const imports = new Map(files.map(file => [file, [{ file: 'lib/i18n/messages.ts', line: 1 }]]));
  const index = catalogueIndex(config, files, [], imports);
  const read = (file: string) => file.includes('en-GB')
    ? '{"course":{"count":"{count} lessons","duplicate":"{count} of {count}"}}'
    : '{"course":{"count":"{count} 课","duplicate":"{count} 课 · 共 {count} 课"}}';
  const input = [
    "courseText(locale, 'course.cuont', { count });",
    "courseText(locale, 'course.count', { total });",
    "courseText(locale, 'course.duplicate', { count: 0 });",
  ].join('\n');
  const sites = inspectSource('pages/Courses.tsx', input).references;
  const references = new Map([['messages/{locale}.json', new Map(sites.map(site => [site.key, [site]]))]]);
  const [result] = auditPackages(config, index, read, compareCatalogues, references);
  assert.equal(result.issues.filter(issue => issue.kind === 'missing literal key').length, 1);
  assert.deepEqual(result.issues.filter(issue => issue.kind === 'message arguments mismatch').map(issue => issue.locale),
    ['en-GB', 'zh-CN']);
  assert.equal(result.issues.length, 3);
});
