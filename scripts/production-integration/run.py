#!/usr/bin/env python3
"""Build two trusted Git commits and exercise their HTTP and browser contracts."""
import argparse
import datetime as dt
import hashlib
import http.client
import json
import os
import pathlib
import re
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent
UTC8 = dt.timezone(dt.timedelta(hours=8))
SHA = re.compile(r'[0-9a-f]{40}')
COURSE_E2E = (
    'test/commerce-courses-workflow.e2e-spec.ts',
    'test/course-write.e2e-spec.ts',
    'test/publishing-lifecycle-races.e2e-spec.ts',
    'test/course-readings.e2e-spec.ts',
    'test/course-study-points.e2e-spec.ts',
    'test/course-text-points.e2e-spec.ts',
    'test/course-package-qa-20261120.e2e-spec.ts',
    'test/course-information.e2e-spec.ts',
    'test/course-editor-persistence.e2e-spec.ts',
    'test/course-exhibits.e2e-spec.ts',
    'test/course-code-upgrade.e2e-spec.ts',
    'test/course-lessons.e2e-spec.ts',
    'test/course-package-learning-point-identity.e2e-spec.ts',
)
# Same source scopes as each repository's reviewed build identity writer.
PORTAL_INPUTS = (
    'package.json package-lock.json next.config.ts tsconfig.json middleware.ts instrumentation.ts apprunner.yaml '
    'Dockerfile .dockerignore eslint.config.mjs app basic-components components config content contracts db deploy '
    'knowledge lib messages modules prompts public repositories science-diagrams scripts services sql'
).split()
ADMIN_INPUTS = (
    'client/index.html client/package.json client/package-lock.json client/public client/scripts client/src '
    'client/tsconfig.app.json client/tsconfig.json client/tsconfig.node.json client/vite.config.ts '
    'server/nest-cli.json server/package.json server/package-lock.json server/prisma server/scripts server/src '
    'server/tsconfig.build.json server/tsconfig.json'
).split()

def source_digest(root, scope, inputs):
    digest = hashlib.sha256(scope.encode() + b'\0')

    def add(relative):
        file = root / relative
        check(not file.is_symlink(), 'unexpected source symlink')
        if file.is_dir():
            for child in sorted(file.iterdir(), key=lambda p: p.name.encode('utf-16-be')):
                add(relative + '/' + child.name)
        elif file.is_file():
            data = file.read_bytes()
            digest.update(relative.encode() + b'\0' + str(len(data)).encode() + b'\0' + data)
        else:
            check(not file.exists(), 'unsupported source entry')

    for entry in inputs:
        add(entry)
    return digest.hexdigest()


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def load(path):
    return json.loads(path.read_text(encoding='utf-8'))

def verify_runtime_identity(port, expected, statuses=(200,)):
    service = expected['service']
    limit = 16 * 1024
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
    try:
        connection.request('GET', '/api/health')
        response = connection.getresponse()
        check(response.status in statuses, f'{service} returned unexpected runtime health status')
        raw = response.read(limit + 1)
    except (OSError, http.client.HTTPException):
        raise RuntimeError(f'{service} runtime health is unavailable') from None
    finally:
        connection.close()
    check(len(raw) <= limit, f'{service} runtime health response is too large')
    try:
        identity = json.loads(raw)
    except ValueError:
        raise RuntimeError(f'{service} runtime health did not return a build identity') from None
    if service == 'learning-guide-admin':
        # The Admin API wraps HealthController in its global success envelope.
        check(response.status == 200 and isinstance(identity, dict)
              and identity.get('success') is True and 'error' in identity and identity['error'] is None
              and not any(key in identity for key in expected),
              'Admin runtime health did not return a success envelope')
        identity = identity.get('data')
        check(isinstance(identity, dict) and identity.get('status') == 'ok'
              and identity.get('environment') == 'LOCAL'
              and isinstance(identity.get('buildCommit'), str) and SHA.fullmatch(identity['buildCommit']),
              'Admin runtime health did not return a local build identity')
    check(isinstance(identity, dict) and all(identity.get(key) == value for key, value in expected.items()),
          f'{service} runtime build identity mismatch')


def hk_date():
    return dt.datetime.now(UTC8).date()

def port():
    with socket.socket() as fd:
        fd.bind(('127.0.0.1', 0))
        return fd.getsockname()[1]

def expected_summary(day):
    return {
        'windows': [
            {'period': period, 'startDate': str(day - dt.timedelta(days=period)),
             'endDate': str(day - dt.timedelta(days=1)), 'visitors': visitors,
             'courseViews': views, 'todayDate': str(day), 'todayRegistrations': 1,
             'newRegistrations': 2, 'historicalTotal': 3, 'coverage': coverage}
            for period, visitors, views, coverage in [(1, 1, 3, 'complete'), (7, 3, 4, 'complete'), (30, 4, 5, 'partial')]
        ],
        'authStatuses': [401, 403], 'verifiedZero': [0, 0, 0], 'unknown': None, 'fullSourceFailure': 503,
    }


def archive(checkout, sha, dest, env):
    def git(*args):
        return subprocess.check_output(['git', '-C', pathlib.Path(checkout).resolve(), *args], cwd=dest.parent, env=env,
                                       stderr=subprocess.DEVNULL, timeout=120)
    check(SHA.fullmatch(sha) and git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip() == sha,
          'requested SHA does not match checkout HEAD')
    dest.mkdir()
    tar = dest.with_suffix('.tar')
    git('archive', '--format=tar', '--output=' + str(tar), sha)
    subprocess.run(['tar', '-xf', tar, '-C', dest], cwd=dest.parent, env=env, check=True, timeout=120,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    tar.unlink()
    for folder in [dest, dest / 'server', dest / 'client']:
        check(all(x.name in ('.env.example', '.env.sample') for x in folder.glob('.env*')),
              'archive contains dotenv configuration')


def count_passing_tests(tap):
    counts = {key: int(n) for key, n in re.findall(r'^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$', tap, re.M)}
    check(counts.get('tests', 0) > 0 and counts.get('pass') == counts['tests']
          and all(counts.get(k) == 0 for k in ('fail', 'skipped', 'cancelled', 'todo')),
          'missing, skipped or incomplete course database tests')
    return counts['pass']


def count_jest(report, expected, *, normalize=str):
    """Require the exact files and reconcile Jest totals with individual assertions."""
    check(expected, 'no expected Jest suites')
    names = {normalize(path) for path in expected}
    check(len(names) == len(expected), 'duplicate expected Jest suite')
    check(isinstance(report, dict), 'invalid Jest report')
    check(report.get('wasInterrupted') is False, 'Jest interrupted or missing wasInterrupted')
    suites = report.get('testResults')
    check(isinstance(suites, list), 'missing Jest testResults')
    seen = set()
    problems = []
    passed = 0
    for suite in suites:
        check(isinstance(suite, dict) and isinstance(suite.get('name'), str), 'missing Jest suite name')
        name = normalize(suite['name'])
        check(name in names, f'unexpected Jest suite: {name}')
        check(name not in seen, f'duplicate Jest suite: {name}')
        seen.add(name)
        if suite.get('status') != 'passed':
            problems.append(f"{name}: suite {suite.get('status')}")
        assertions = suite.get('assertionResults')
        check(isinstance(assertions, list) and assertions, f'{name}: no Jest assertions')
        for index, test in enumerate(assertions, 1):
            check(isinstance(test, dict), f'{name}: invalid assertion #{index}')
            if test.get('status') != 'passed':
                title = test.get('fullName') or test.get('title') or f'assertion #{index}'
                problems.append(f"{name}: {test.get('status')} — {title}")
        passed += len(assertions)
    problems.extend(f'missing Jest suite: {name}' for name in sorted(names - seen))
    check(not problems, '\n'.join(problems))
    check(report.get('success') is True, 'Jest success must be true')
    counts = {
        'numTotalTestSuites': len(names), 'numPassedTestSuites': len(names),
        'numTotalTests': passed, 'numPassedTests': passed, 'numFailedTests': 0,
        'numFailedTestSuites': 0, 'numPendingTests': 0, 'numPendingTestSuites': 0,
        'numRuntimeErrorTestSuites': 0, 'numTodoTests': 0,
    }
    for key, n in counts.items():
        check(type(report.get(key)) is int and report[key] == n, f'Jest {key}: expected {n}, got {report.get(key)}')
    return passed


def count_course_e2e(report, server):
    try:
        return count_jest(report, [server / path for path in COURSE_E2E])
    except RuntimeError as error:
        raise RuntimeError('missing, failed or incomplete course E2E tests') from error


def run_course_e2e(run, npm, server, root, database):
    media, packages = root / 'e2e-media', root / 'e2e-packages'
    for directory in (media, packages):
        directory.mkdir(mode=0o700)
    report = root / 'course-e2e.json'
    run([npm, 'run', 'test:e2e', '--', '--runInBand', '--ci', '--runTestsByPath', *COURSE_E2E,
         '--json', '--outputFile', report],
        {'NODE_ENV': 'test', 'CI': 'true', 'DATABASE_URL': database, 'HELPDESK_TEST_DATABASE_URL': database,
         'COURSE_MEDIA_ROOT': str(media), 'COURSE_PACKAGE_ROOT': str(packages)}, server, timeout=900)
    check(report.is_file() and not report.is_symlink(), 'missing course E2E report')
    return count_course_e2e(load(report), server)


def migration_manifest(admin):
    paths = (admin / 'server/prisma/migrations').glob('*/migration.sql')
    rows = sorted(f'{p.parent.name}|{hashlib.sha256(p.read_bytes()).hexdigest()}' for p in paths)
    check(rows, 'no Prisma migrations')
    return rows


SEED = """
(async () => {
  const {ensureSchema,getPool,query} = require('./services/persistence/db.ts')
  await ensureSchema();
  const value = JSON.stringify({version:1,users:[],sessions:[],courses:[]});
  await query("INSERT INTO app_files(path,storage,content,byte_size) VALUES ('learning_guide/product.json','db',$1,$2)", [value,Buffer.byteLength(value)]);
  await getPool().end()
})().catch(() => process.exit(1));
"""

class SafeArguments(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, 'preflight: invalid arguments; see --help (external database configuration is unsupported)\n')


def approved_work_root(work_root):
    if work_root is not None:
        source, value = '--work-root', work_root
    else:
        # An explicitly configured but unusable directory must not redirect the run.
        source = next((name for name in ('RUNNER_TEMP', 'TMPDIR', 'TEMP', 'TMP') if name in os.environ), None)
        if os.environ.get('GITHUB_ACTIONS') == 'true':
            check(source == 'RUNNER_TEMP', 'RUNNER_TEMP is required on GitHub Actions')
        value = os.environ[source] if source else tempfile.gettempdir()
    path = pathlib.Path(value)
    check(path.is_absolute() and path.is_dir(), f'{source or "system temp"} must be an existing absolute directory')
    return path.resolve(strict=True)


def temporary_workspace(work_root):
    return tempfile.TemporaryDirectory(prefix='lg-qa-', dir=str(approved_work_root(work_root)))


def private_workspace(path, approved):
    root = pathlib.Path(path)
    check(root.parent == approved and root.resolve(strict=True) == root and root.is_dir()
          and re.fullmatch(r'lg-qa-[a-z0-9_]{8}', root.name), 'unexpected private workspace')
    info = root.stat()
    check(info.st_uid == os.getuid() and info.st_mode & 0o777 == 0o700, 'workspace is not private')
    return root


def main():
    parser = SafeArguments(description=__doc__, allow_abbrev=False)
    parser.add_argument('--admin-only', action='store_true', help='exercise Admin without a Portal checkout')
    parser.add_argument('--work-root', help='existing absolute parent (overrides RUNNER_TEMP, TMPDIR, TEMP, TMP and system temp)')
    parser.add_argument('--portal')
    parser.add_argument('--portal-sha')
    parser.add_argument('--install-browser-deps', action='store_true', help='install browser system libraries on disposable Linux CI runners')
    for arg in ('admin', 'pg-bin', 'admin-sha'):
        parser.add_argument('--' + arg, required=True)
    parser.add_argument('--node', default=shutil.which('node'))
    parser.add_argument('--browser-cache', help='optional browser cache directory, otherwise private to this run')
    args = parser.parse_args()
    paired = not args.admin_only
    if paired != bool(args.portal) or paired != bool(args.portal_sha):
        parser.error('provide both Portal arguments for a paired run')
    stage = 'preflight'
    today = hk_date()
    children = []
    work = None
    try:
        check(not any(key in os.environ for key in ('DATABASE_URL', 'PGHOST', 'PGHOSTADDR', 'PGDATABASE', 'PGSERVICE', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATA', 'PGSERVICEFILE')), 'inherited database configuration; launch from a clean shell')
        check((not paired or SHA.fullmatch(args.portal_sha)) and SHA.fullmatch(args.admin_sha), 'expected full lowercase Git SHAs')
        pg = pathlib.Path(args.pg_bin).resolve(strict=True)
        node = str(pathlib.Path(args.node).resolve(strict=True)) if args.node else ''
        check(node and os.access(node, os.X_OK), 'Node executable missing')
        for executable in ('postgres', 'initdb', 'psql', 'pg_config'):
            check(os.access(pg / executable, os.X_OK), 'PostgreSQL executable missing: ' + executable)
        approved_root = approved_work_root(args.work_root)
        work = temporary_workspace(approved_root)
        root = private_workspace(work.name, approved_root)
        browser_cache = pathlib.Path(args.browser_cache).resolve() if args.browser_cache else root / 'browsers'
        npm = pathlib.Path(shutil.which('npm') or '').resolve(strict=True)
        check(npm.is_file(), 'npm executable missing')
        base_env = {
            'PATH': os.pathsep.join([str(pathlib.Path(node).parent), str(npm.parent), os.defpath]),
            'LANG': 'C', 'AWS_EC2_METADATA_DISABLED': 'true', 'HOME': str(root), 'TMPDIR': str(root), 'TEMP': str(root), 'TMP': str(root),
            'PLAYWRIGHT_BROWSERS_PATH': str(browser_cache),
        }
        node_version = subprocess.check_output([node, '--version'], env=base_env, cwd=root, text=True).strip()
        check(node_version.startswith('v22.'), 'use Node 22, as in CI')
        stage = 'archive'
        portal, admin = root / 'portal', root / 'admin'
        if paired:
            archive(args.portal, args.portal_sha, portal, base_env)
        archive(args.admin, args.admin_sha, admin, base_env)
        scripts = admin / 'scripts/production-integration'
        check((scripts / 'run.py').read_bytes() == (HERE / 'run.py').read_bytes(),
              'launcher differs from requested Admin commit')
        contract = portal / 'tests/production-reporting/contract.cjs'
        pg_test = admin / 'server/test/study-save.pg.test.cjs'
        probes = [scripts / name for name in ('probe.cjs', 'course.cjs', 'tls-proxy.cjs', 'loopback.cjs')]
        probes.append(pg_test)
        probes.extend(admin / 'server' / path for path in (*COURSE_E2E, 'test/jest-e2e.json'))
        if paired:
            delivery = admin / 'scripts/check-lesson-delivery.cjs'
            notification_test = scripts / 'notification-catalogue.test.mjs'
            probes.extend((contract, delivery, notification_test))
        check(all(p.is_file() and not p.is_symlink() for p in probes), 'missing versioned test or contract')
        probe_bytes = {p: p.read_bytes() for p in probes}
        pdigest = source_digest(portal, 'portal-source-v1', PORTAL_INPUTS) if paired else None
        adigest = source_digest(admin, 'admin-managed-node-v1', ADMIN_INPUTS)
        migrations = migration_manifest(admin)
        # Only dependency caches are shared. npm configuration, cloud credentials,
        # provider tokens and real database settings stay outside the children.
        build_env = {**base_env, 'CI': '1', 'NEXT_TELEMETRY_DISABLED': '1',
                     'npm_config_cache': str(pathlib.Path.home() / '.npm'),
                     'npm_config_logs_dir': str(root / 'logs'), 'npm_config_fetch_retries': '1',
                     'PLAYWRIGHT_SKIP_BROWSER_GC': '1'}
        cache = pathlib.Path.home() / '.cache/prisma'
        if cache.is_dir():
            shutil.copytree(cache, root / '.cache/prisma')
        builds = [(admin / 'server', args.admin_sha), (admin / 'client', args.admin_sha)]
        if paired:
            builds.append((portal, args.portal_sha))
        for folder, sha in builds:
            def build(label, *cmd):
                nonlocal stage
                stage = folder.name + '-' + label
                print(stage, file=sys.stderr, flush=True)
                with (root / (stage + '.log')).open('wb') as log:
                    subprocess.run(cmd, cwd=folder, env={**build_env, 'BUILD_COMMIT': sha},
                                   stdout=log, stderr=log, check=True, timeout=1200)
            build('dependencies', npm, 'ci', '--prefer-offline', '--no-audit', '--no-fund')
            if folder == admin / 'server':
                build('prisma', node, 'node_modules/prisma/build/index.js', 'generate')
            if folder == admin / 'client':
                flags = ['--with-deps'] if args.install_browser_deps else []
                build('chromium', node, 'node_modules/playwright/cli.js', 'install', 'chromium', '--only-shell', *flags)
            build('production', npm, 'run', 'build')
        stage = 'verify-production-builds'
        check(all(p.read_bytes() == data for p, data in probe_bytes.items()), 'versioned probe changed during build')
        if paired:
            pi = load(portal / '.next/build-identity.json')
            check(pi.get('buildCommit') == args.portal_sha and pi.get('sourceDigest') == pdigest, 'Portal build identity mismatch')
            check(pi.get('buildId') == (portal / '.next/BUILD_ID').read_text().strip(), 'Next build ID mismatch')
            check(source_digest(portal, 'portal-source-v1', PORTAL_INPUTS) == pdigest, 'Portal checkout source mismatch')
        ai = load(admin / 'server/dist/build-info.json')
        check(ai.get('buildCommit') == args.admin_sha and ai.get('sourceDigest') == adigest, 'Admin build identity mismatch')
        check(source_digest(admin, 'admin-managed-node-v1', ADMIN_INPUTS) == adigest, 'Admin checkout source mismatch')
        for required in (admin / 'server/dist/main.js', admin / 'client/dist/index.html',
                         admin / 'server/prisma/schema.prisma', admin / 'client/node_modules/playwright'):
            check(required.exists(), 'missing built artifact: ' + required.name)
        version = subprocess.check_output([pg / 'postgres', '--version'], env=base_env, cwd=root, text=True).strip()
        check(re.search(r'\b16\.', version), 'PostgreSQL 16 required')
        share = subprocess.check_output([pg / 'pg_config', '--sharedir'], env=base_env, cwd=root, text=True).strip()
        check((pathlib.Path(share) / 'postgres.bki').is_file(), 'invalid pg_config sharedir')
        stage = 'initialize-private-cluster'
        owner = 'qa_' + secrets.token_hex(12)
        pdbname, adbname, e2ename = owner + '_p', owner + '_a', owner + '_e'
        password = secrets.token_hex(32)
        token = secrets.token_hex(32)
        pgport, portalport, adminport, tlsport = [port() for _ in range(4)]
        check(len({pgport, portalport, adminport, tlsport}) == 4, 'ephemeral port collision')
        pgdata = root / 'pg'
        env = base_env

        def run(argv, extra=None, cwd=None, data=None, timeout=120):
            p = subprocess.run(argv, cwd=cwd or root, env={**env, **(extra or {})}, input=data, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, text=True, timeout=timeout)
            check(p.returncode == 0, 'command failed: ' + pathlib.Path(argv[0]).name + ' (' + str(p.returncode) + ')')
            return p.stdout

        def start(name, argv, extra=None, cwd=None):
            with (root / (name + '.log')).open('wb') as log:
                proc = subprocess.Popen(argv, cwd=cwd or root, env={**env, **(extra or {})}, stdin=subprocess.DEVNULL,
                                        stdout=log, stderr=log, start_new_session=True)
            children.insert(0, proc)
            return proc

        pwfile = root / 'pw'
        pwfile.write_text(password + '\n', encoding='utf-8')
        pwfile.chmod(0o600)
        run([pg / 'initdb', '-L', share, '-D', pgdata, '-U', owner, '-A', 'scram-sha-256', '--pwfile', pwfile, '--no-locale', '--encoding=UTF8'])
        pwfile.unlink()
        # Relative to the private PGDATA, so even long runner roots fit AF_UNIX.
        socketdir = pgdata / 's'
        socketdir.mkdir(mode=0o700)
        pgproc = start('pg', [pg / 'postgres', '-D', pgdata, '-h', '127.0.0.1', '-p', str(pgport),
                              '-k', socketdir.name, '-c', 'cluster_name=' + owner], cwd=pgdata)
        psql = [pg / 'psql', '-X', '-w', '-h', '127.0.0.1', '-p', str(pgport), '-U', owner, '-v', 'ON_ERROR_STOP=1', '-At']
        pgcred = {'PGPASSWORD': password}
        identity = 'SELECT current_setting(\'data_directory\') || \'|\' || current_setting(\'cluster_name\');'
        for attempt in range(60):
            check(pgproc.poll() is None, 'private PostgreSQL exited')
            try:
                value = run([*psql, '-d', 'postgres', '-c', identity], pgcred, timeout=2).strip()
                break
            except (RuntimeError, subprocess.TimeoutExpired):
                time.sleep(.25)
        else:
            raise RuntimeError('private PostgreSQL did not start')
        check(value == f'{pgdata}|{owner}', 'unexpected PostgreSQL cluster')
        check((socketdir / f'.s.PGSQL.{pgport}').is_socket(), 'private PostgreSQL socket missing')
        for db in ((pdbname, adbname, e2ename) if paired else (adbname, e2ename)):
            run([*psql, '-d', 'postgres', '-c', f'CREATE DATABASE {db};'], pgcred)
        check(run([*psql, '-d', adbname, '-c', "select default_version from pg_available_extensions where name='vector'"], pgcred).strip() == '0.8.7', 'pgvector 0.8.7 unavailable')
        pdb = f'postgresql://{owner}:{password}@127.0.0.1:{pgport}/{pdbname}?sslmode=disable'
        adb = f'postgresql://{owner}:{password}@127.0.0.1:{pgport}/{adbname}?sslmode=disable'
        e2edb = f'postgresql://{owner}:{password}@127.0.0.1:{pgport}/{e2ename}?sslmode=disable'
        purl = f'http://127.0.0.1:{portalport}'
        adminurl = f'https://127.0.0.1:{tlsport}'
        stage = 'schema-and-migrations'
        penv = {'APP_ENV': 'DEV', 'PAYMENT_MODE': 'demo', 'ADMIN_HOSTS': 'admin.invalid', 'STORAGE_BACKEND': 'postgres',
                'DATA_S3_BUCKET': 'local-fixture.invalid', 'DATABASE_URL': pdb, 'DATABASE_SSL': '0', 'PORTAL_STUDENTS_TOKEN': token,
                'SESSION_SECRET': secrets.token_hex(32), 'REPORTING_ANALYTICS_APPROVED': 'true',
                'REPORTING_ANALYTICS_START_DATE': str(today-dt.timedelta(days=10)),
                'REPORTING_ANALYTICS_VERIFIED_THROUGH': str(today-dt.timedelta(days=1))}
        if paired:
            run([node, '--import', 'tsx', '--require', './scripts/register-tsconfig-paths.cjs', '-e', SEED], penv, portal)
        # E2E fixtures provision employees and mutate media. Keep those writes
        # out of the database used by the study tests and browser bootstrap.
        for name, url in ((adbname, adb), (e2ename, e2edb)):
            run([node, 'node_modules/prisma/build/index.js', 'migrate', 'deploy'], {'DATABASE_URL': url}, admin / 'server')
            applied = run([*psql, '-d', name, '-c',
                           'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL'], pgcred)
            check(sorted(applied.splitlines()) == migrations, 'Prisma migration names or checksums differ from the Git archive')
            check(run([*psql, '-d', name, '-c', "select extversion || '|' || '[1,2,3]'::vector from pg_extension where extname='vector'"], pgcred).strip() == '0.8.7|[1,2,3]', 'vector extension load failed')
        if paired:
            stage = 'notification-catalogue-contract'
            notification_tap = run([node, '--experimental-strip-types', '--test', '--test-reporter=tap',
                                    notification_test], cwd=portal)
            notification_count = count_passing_tests(notification_tap)
            check(notification_count >= 7, 'missing notification catalogue checks')
            print(f'notification-catalogue-contract: {notification_count} passed, no skipped tests', file=sys.stderr)
            stage = 'lesson-delivery-contract'
            delivery_tap = run([node, '--require', './scripts/register-tsconfig-paths.cjs', '--import', 'tsx',
                                '--test', '--test-reporter=tap', delivery], cwd=portal)
            delivery_count = count_passing_tests(delivery_tap)
            check(delivery_count >= 11, 'missing renumbering, bilingual lesson delivery or catalogue checks')
            print(f'lesson-delivery-contract: {delivery_count} passed, no skipped tests', file=sys.stderr)
        stage = 'course-e2e-tests'
        e2e_passed = run_course_e2e(run, npm, admin / 'server', root, e2edb)
        print(f'course-e2e-tests: {len(COURSE_E2E)} suites, {e2e_passed} passed, no skipped tests', file=sys.stderr)
        stage = 'course-database-tests'
        tap = run([node, '--test', '--test-reporter=tap', 'test/study-save.pg.test.cjs'],
                  {'STUDY_TEST_DATABASE_URL': adb}, admin / 'server')
        passed = count_passing_tests(tap)
        print('course-database-tests: ' + str(passed) + ' passed, no skipped tests', file=sys.stderr)
        stage = 'start-production-services'
        if paired:
            start('portal', [node, 'node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', str(portalport)], penv, portal)
        login = secrets.token_hex(14) + '@example.invalid'
        restricted = secrets.token_hex(14) + '@example.invalid'
        login_password = 'Qa!' + secrets.token_hex(24)
        start('admin', [node, '--require', scripts / 'loopback.cjs', 'dist/main'], {'APP_ROLES': 'admin', 'ADMIN_CAPABILITIES': 'reporting,accounts,course', 'APP_ENV': 'LOCAL',
            'NODE_ENV': 'production', 'DATABASE_URL': adb, 'PORTAL_STUDENTS_BASE_URL': purl, 'PORTAL_STUDENTS_TOKEN': token, 'PORT': str(adminport),
            'BOOTSTRAP_ADMIN_EMAIL': login, 'BOOTSTRAP_ADMIN_PASSWORD': login_password, 'CLIENT_DIST_DIR': str(admin / 'client/dist')}, admin / 'server')
        certificate, key = root / 'tls.pem', root / 'tls.key'
        run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
             '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', certificate])
        start('tls', [node, scripts / 'tls-proxy.cjs', key, certificate, str(tlsport), str(adminport)])
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def http_status(url, headers=None):
            try:
                with opener.open(urllib.request.Request(url, headers=headers or {}), timeout=2) as response:
                    return response.status
            except urllib.error.HTTPError as error:
                error.close()
                return error.code
            except (urllib.error.URLError, TimeoutError):
                return 0

        # Portal's generic health also checks cloud readiness. This offline
        # fixture has no cloud backend and gates on the report route instead.
        for attempt in range(120):
            check(all(child.poll() is None for child in children), 'a private service exited before readiness')
            pstatus = http_status(purl + '/api/integration/reporting/students?period=1',
                                  {'Authorization': 'Bearer ' + token}) if paired else None
            astatus = http_status(f'http://127.0.0.1:{adminport}/api/health')
            if astatus == 200 and (not paired or pstatus == 200):
                break
            time.sleep(.5)
        else:
            raise RuntimeError(f'readiness failed: Portal report {pstatus}, Admin health {astatus}')
        stage = 'verify-runtime-builds'
        # Admin runs as LOCAL and reports its commit. Its digest is checked on
        # disk above. Portal runs as DEV and reports both artifact identities.
        verify_runtime_identity(adminport, {'service': 'learning-guide-admin', 'buildCommit': args.admin_sha})
        if paired:
            verify_runtime_identity(portalport, {'service': 'learning-guide', 'buildCommit': args.portal_sha,
                                                'archiveDigest': pdigest, 'buildId': pi['buildId']}, (200, 503))
        stage = 'browser-assertions'
        marker = secrets.token_hex(32)
        markerfile = root / 'run-proof'
        markerfile.write_text(marker, encoding='ascii')
        markerfile.chmod(0o600)
        check(hk_date() == today, 'Hong Kong midnight crossed during setup; retry')
        mode = 'paired' if paired else 'admin'
        probe_input = {'mode': mode, 'contract': str(contract), 'psql': str(pg / 'psql'), 'port': pgport, 'owner': owner, 'pgdata': str(pgdata), 'workRoot': str(approved_root), 'password': password, 'portalName': pdbname, 'adminName': adbname,
                       'portal': purl, 'admin': adminurl, 'token': token, 'login': login, 'restricted': restricted,
                       'loginPassword': login_password, 'today': str(today), 'playwright': str(admin / 'client/node_modules/playwright'), 'marker': marker, 'launcherPid': os.getpid()}
        result = subprocess.run([node, scripts / 'probe.cjs'], env=env, cwd=root, input=json.dumps(probe_input),
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=240)
        results = json.loads(result.stdout)
        if result.returncode:
            failed = results.get('failedStage', '')
            line = results.get('line', '')
            if not re.fullmatch(r'[a-z-]{2,40}', failed):
                failed = 'unexpected'
            if not re.fullmatch(r'(probe|course|contract)\.cjs:[0-9]+', line):
                line = ''
            raise RuntimeError('probe stage failed: ' + failed + ' ' + line)
        check(hk_date() == today, 'Hong Kong midnight crossed while probing; discard and retry')
        check(results.get('course') == {'initialRevision': 7, 'droppedResponseRetried': True, 'conflict': 412, 'resolvedRevision': 9,
              'lateReplayRevision': 8, 'changedReplay': 409, 'persistedReceipts': 2,
              'anonymous': 401, 'revokedReplay': 403, 'viewOnlyWrite': 403}, 'unexpected course result')
        if paired:
            stage = 'report-comparison'
            check(results.get('summary') == expected_summary(today), 'unexpected report values or Hong Kong dates')
        print(json.dumps({'schemaVersion': 2, 'mode': mode, 'adminSha': args.admin_sha, 'adminDigest': adigest,
                          'pgVersion': version, 'pgvectorVersion': '0.8.7', 'migrations': len(migrations),
                          'nodeVersion': node_version, 'courseDatabaseTests': passed, 'course': results['course'],
                          'courseE2eSuites': len(COURSE_E2E), 'courseE2eTests': e2e_passed,
                          **({'portalSha': args.portal_sha, 'portalDigest': pdigest, 'lessonDeliveryTests': delivery_count,
                              'notificationCatalogueTests': notification_count, 'summary': results['summary']} if paired else {})},
                         ensure_ascii=False, indent=2))
        return 0
    except (RuntimeError, OSError, ValueError, TypeError, subprocess.SubprocessError, StopIteration) as exc:
        if stage == 'browser-assertions' and hk_date() != today:
            print('report-assertions: Hong Kong midnight crossed; no comparison; retry', file=sys.stderr)
        else:
            # Child stderr, request bodies, cookie jars and database URLs never leave the run directory.
            reason = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
            print(f'{stage}: {reason}', file=sys.stderr)
        return 1
    finally:
        for proc in children:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                except ProcessLookupError:
                    pass
        if work:
            work.cleanup()

if __name__ == '__main__':
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: sys.exit(130))
    sys.exit(main())
