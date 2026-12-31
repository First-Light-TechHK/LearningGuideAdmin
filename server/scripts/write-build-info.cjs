const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const { createHash } = require('node:crypto');

const buildInputs = [
  'client/index.html', 'client/package.json', 'client/package-lock.json',
  'client/public', 'client/scripts', 'client/src',
  'client/tsconfig.app.json', 'client/tsconfig.json',
  'client/tsconfig.node.json', 'client/vite.config.ts',
  'server/nest-cli.json', 'server/package.json', 'server/package-lock.json',
  'server/prisma', 'server/scripts', 'server/src',
  'server/tsconfig.build.json', 'server/tsconfig.json',
];

function sourceDigest(serverRoot) {
  const hash = createHash('sha256').update('admin-managed-node-v1\0');
  function add(relative) {
    const root = relative.startsWith('server/') ? serverRoot : path.resolve(serverRoot, '../client');
    const file = path.join(root, relative.slice(7));
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(file).sort()) add(relative + '/' + child);
      return;
    }
    if (!stat.isFile()) throw new Error('Unsupported source entry: ' + relative);
    const bytes = fs.readFileSync(file);
    hash.update(relative).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }
  for (const input of buildInputs) add(input);
  return hash.digest('hex');
}

if (require.main !== module) {
  module.exports = { sourceDigest };
  return;
}

const digest = sourceDigest(process.cwd());
if (process.argv[2] === '--source-digest') {
  console.log(digest);
  return;
}
const supplied = (process.env.BUILD_COMMIT || '').trim();
if (supplied && !/^[0-9a-f]{40}$/.test(supplied)) throw new Error('BUILD_COMMIT must be a lowercase full 40-character commit SHA');
let gitCommit = null;
let dirty = false;
try {
  gitCommit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
} catch (error) {
  // The normal checkout builds from server/. A source archive has no Git marker.
  if (supplied && (fs.existsSync(path.resolve('.git')) || fs.existsSync(path.resolve('../.git')))) {
    throw new Error('BUILD_COMMIT requires a verifiable Git checkout', { cause: error });
  }
}
if (gitCommit) {
  // Fail closed if worktree status cannot be established, including untracked source.
  dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim().length > 0;
}
if (supplied && gitCommit && (supplied !== gitCommit || dirty)) throw new Error('BUILD_COMMIT must match a clean checked-out commit');
const buildCommit = supplied || (!dirty && /^[0-9a-f]{40}$/.test(gitCommit || '') ? gitCommit : null);
if (!fs.statSync(path.join('dist', 'main.js'), {throwIfNoEntry: false})?.isFile()) {
  throw new Error('Missing server entrypoint dist/main.js. Check tsconfig.build.json.');
}
fs.writeFileSync(path.join('dist','build-info.json'), JSON.stringify({ buildCommit, sourceDigest: digest })+'\n');
