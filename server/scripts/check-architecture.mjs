// CI only. Analyse local source without loading application modules or writing JS.
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = fileURLToPath(import.meta.url);
const ks = new Set(['ks', 'courses', 'pages', 'releases', 'sync', 'tags', 'files']);

function domain(file) {
  if (file.startsWith('ks/contract/')) return 'KS contract';
  const root = file.split('/')[0];
  if (ks.has(root)) return 'KS';
  return { ai: 'Agent', backoffice: 'BackOffice', contracts: 'contract' }[root];
}

const forbidden = {
  Agent: ['KS', 'BackOffice'],
  KS: ['Agent', 'BackOffice'],
  BackOffice: ['Agent', 'KS', 'KS contract'],
  contract: ['Agent', 'KS', 'BackOffice'],
  'KS contract': ['Agent', 'KS', 'BackOffice'],
};

// Keep the two budgeted pg pools and the Nest-managed Prisma owner separate.
const owners = {
  'pg.Pool': ['backoffice/lib/db.ts', 'commerce-courses/sandbox-write-lock.ts'],
  '@prisma/client.PrismaClient': ['prisma/prisma.service.ts'],
  'prisma/prisma.service.ts.PrismaService': ['prisma/prisma.module.ts'],
};

// Existing synchronous reads are debt, not a licence for another call site.
const existingReads = new Map([
  ['health/build-identity.ts:readBuildIdentity:fs.readFileSync', 1],
  ['ai/prompt-files.ts:readPromptFile:fs.readFileSync', 2],
  ['commerce-courses/heavy-tasks.ts:runImportWorker:fs.existsSync', 1],
  ['backoffice/modules/helpdesk/faqs/release-check/questions.ts:loadReleaseEvalItems:fs.readFileSync', 1],
  ['backoffice/modules/helpdesk/demo/helpdeskDemoSeed.ts:readLibrary:fs.readFileSync', 1],
  ['backoffice/modules/helpdesk/demo/helpdeskDemoSeed.ts:readMap:fs.readFileSync', 1],
  ['common/build-version.ts:readBuildVersion:fs.readFileSync', 1],
]);

function inspect(source, file, locate, report) {
  const names = new Map([['Atomics', 'Atomics']]);
  const strings = new Map();
  const edges = new Map();
  const counts = new Map();
  const created = new Set();
  const issues = [];
  const literal = n => n && (ts.isStringLiteralLike(n) ? n.text : strings.get(n.text));
  const load = n => ts.isCallExpression(n) &&
    (n.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(n.expression) && n.expression.text === 'require'));
  function origin(n) {
    if (ts.isIdentifier(n)) return names.get(n.text);
    if (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n)) return origin(n.expression);
    if (load(n)) return locate(literal(n.arguments[0]));
    if (ts.isPropertyAccessExpression(n)) return origin(n.expression) + '.' + n.name.text;
    if (ts.isElementAccessExpression(n)) return origin(n.expression) + '.' + literal(n.argumentExpression);
  }
  function bind(name, value) {
    if (ts.isIdentifier(name)) names.set(name.text, value);
    if (ts.isObjectBindingPattern(name)) {
      for (const part of name.elements) {
        names.set(part.name.text, value + '.' + (part.propertyName ?? part.name).text);
      }
    }
  }
  function visit(n, scope) {
    if (ts.isFunctionLike(n) && n.name) scope = n.name.text;
    if (ts.isImportDeclaration(n) || (ts.isExportDeclaration(n) && n.moduleSpecifier) || load(n)) {
      const id = load(n) ? literal(n.arguments[0]) : n.moduleSpecifier.text;
      if (!id) report('A04', file, 'non-literal module load');
      else {
        const to = locate(id);
        const clause = n.importClause;
        if (clause?.name) names.set(clause.name.text, to);
        const bindings = clause?.namedBindings;
        // The published KS snapshot transitively uses the course numbering
        // policy. Only its single environment selector crosses this boundary.
        const only = !clause?.name && bindings?.elements?.length === 1 && bindings.elements[0];
        const symbol = only && (only.propertyName ?? only.name).text;
        const bridge =
          (file === 'commerce-courses/lesson-numbering.ts' &&
           to === 'backoffice/lib/env.ts' && symbol === 'appEnvName') ||
          // Engine_Split_Implementation.md: KnowledgeModule binds this adapter.
          (file.startsWith('knowledge/') &&
           to === 'ai/embedding/embedding.service.ts' && symbol === 'EmbeddingService');
        // A second, unrestricted load of that same file still counts.
        edges.set(to, bridge && edges.get(to) !== false);
        if (bindings && ts.isNamespaceImport(bindings)) names.set(bindings.name.text, to);
        for (const part of bindings?.elements ?? []) {
          names.set(part.name.text, to + '.' + (part.propertyName ?? part.name).text);
        }
      }
    }
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isStringLiteralLike(n.initializer) && (n.parent?.flags & ts.NodeFlags.Const)) {
        strings.set(n.name.text, n.initializer.text);
      }
      bind(n.name, origin(n.initializer));
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isExpressionWithTypeArguments(n)) {
      const api = origin(n.expression);
      const key = file + ':' + scope + ':' + api;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (Object.hasOwn(owners, api)) {
        if (!owners[api].includes(file) || created.has(api)) report('A07', file, api);
        created.add(api);
      }
      if (/^(?:(?:fs|crypto|child_process|zlib)\.\w+Sync|Atomics\.wait)$/.test(api) &&
          counts.get(key) > (existingReads.get(key) ?? 0)) issues.push(key);
    }
    ts.forEachChild(n, child => visit(child, scope));
  }
  visit(source, '');
  return { edges, issues };
}

function checkGraph(graph, report) {
  const done = new Set();
  const chain = [];
  function walk(file) {
    const index = chain.indexOf(file);
    if (index !== -1) return report('A03', ...chain.slice(index), file);
    if (done.has(file)) return;
    done.add(file);
    chain.push(file);
    for (const to of graph.get(file).edges.keys()) if (graph.has(to)) walk(to);
    chain.pop();
  }
  for (const file of graph.keys()) walk(file);

  // A shortest witness per destination and source domain. Shared helpers and
  // barrels are transparent, including those outside the three named domains.
  for (const side of [...Object.keys(forbidden), 'request']) {
    const request = side === 'request';
    const queue = [...graph.keys()].filter(f => request
      ? /\.(controller|guard|interceptor|middleware)\.[cm]?ts$/.test(f)
      : domain(f) === side).map(f => [f]);
    const seen = new Set(queue.flat());
    for (const path of queue) {
      const file = path.at(-1);
      if (request) for (const issue of graph.get(file).issues) report('A08', ...path, issue);
      for (const [to, bridge] of graph.get(file).edges) {
        if (!graph.has(to) || seen.has(to) || (side === 'KS' && bridge)) continue;
        seen.add(to);
        const contract = side.endsWith('contract');
        if (!request && (forbidden[side].includes(domain(to)) ||
            (contract && /^(commerce-courses|knowledge)\//.test(to)))) {
          report(contract ? 'A09' : path.length === 1 ? 'A01' : 'A02', ...path, to);
        } else queue.push([...path, to]);
      }
    }
  }
}

export function check(root) {
  const config = resolve(root, 'tsconfig.build.json');
  const parsed = ts.getParsedCommandLineOfConfigFile(config, {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw Error(String(d.messageText)); },
  });
  if (parsed.errors.length) throw Error(String(parsed.errors[0].messageText));
  const src = resolve(root, 'src');
  const local = path => relative(src, path).replaceAll('\\', '/');
  const files = parsed.fileNames.filter(path =>
    !/(^|\/)(tests?|__tests__|scripts)\//.test(local(path)) &&
    !/\.(spec|test|d)\.[cm]?ts$/.test(path) && local(path) !== 'ai/sync-prompts.ts');
  if (!files.length) throw Error('No production source files');
  const graph = new Map();
  const errors = new Set();
  const report = (id, ...path) => { errors.add(id + ' ' + path.join(' -> ')); };
  const production = new Set(files);
  const cache = ts.createModuleResolutionCache(root, name => name, parsed.options);
  // Use the compiler's type erasure (including implicit type imports and
  // decorator metadata). No dependencies or lib declarations need to be read.
  const program = ts.createProgram(files, {
    ...parsed.options, module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    declaration: false, incremental: false, noEmit: false, noEmitOnError: false,
    noResolve: true, noLib: true, noCheck: true, types: [],
  });
  if (program.getSyntacticDiagnostics().length) throw Error('Invalid TypeScript source');
  const emit = program.emit(undefined, () => {}, undefined, false, {
    after: [() => source => {
      const file = local(source.fileName);
      function locate(id) {
        if (!id) return;
        const result = ts.resolveModuleName(id, source.fileName, parsed.options, ts.sys, cache).resolvedModule;
        if (!result || result.isExternalLibraryImport) {
          if (!result && id.startsWith('.')) report('A05', file, 'unresolved ' + id);
          return id.replace(/^node:/, '');
        }
        const to = local(result.resolvedFileName);
        if (!production.has(result.resolvedFileName) && !result.resolvedFileName.endsWith('.d.ts')) {
          report('A05', file, 'non-production module ' + to);
        }
        return to;
      }
      graph.set(file, inspect(source, file, locate, report));
      return source;
    }],
  });
  if (emit.emitSkipped || graph.size !== files.length) throw Error('Incomplete production module graph');
  checkGraph(graph, report);
  return { modules: graph.size, errors: [...errors].sort() };
}

if (process.argv[1] && resolve(process.argv[1]) === here) {
  const { modules, errors } = check(resolve(dirname(here), '..'));
  console.log('Admin architecture:', modules, 'modules,', errors.length, 'violations');
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
