"""Local guard tests, including failure paths that must never become 'skipped'."""
import copy
import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import run


class RunnerTest(unittest.TestCase):
    def test_work_root_precedence_and_platform_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve()
            local = parent / 'local work root'
            runner = parent / 'runner temp'
            other = parent / 'another temp'
            for directory in (local, runner, other):
                directory.mkdir()
            with patch.dict(os.environ, {'GITHUB_ACTIONS': 'true', 'RUNNER_TEMP': str(runner),
                                         'TMPDIR': str(other)}, clear=True):
                self.assertEqual(run.approved_work_root(None), runner)
                self.assertEqual(run.approved_work_root(str(local)), local)
                with run.temporary_workspace(None) as path:
                    self.assertEqual(run.private_workspace(path, runner).parent, runner)
                    with self.assertRaises(RuntimeError):
                        run.private_workspace(path, local)
            for name in ['TMPDIR', 'TEMP', 'TMP']:
                with patch.dict(os.environ, {name: str(other)}, clear=True):
                    self.assertEqual(run.approved_work_root(None), other)
            with patch.dict(os.environ, {}, clear=True), patch.object(run.tempfile, 'gettempdir', return_value=str(other)):
                self.assertEqual(run.approved_work_root(None), other)

    def test_configured_work_root_cannot_fall_back(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve()
            child = parent / 'approved'
            child.mkdir()
            alias = parent / 'alias'
            alias.symlink_to(child, target_is_directory=True)
            self.assertEqual(run.approved_work_root(str(alias)), child)
            for env in ({'GITHUB_ACTIONS': 'true', 'TMPDIR': str(parent)},
                        {'RUNNER_TEMP': '', 'TMPDIR': str(parent)},
                        {'RUNNER_TEMP': str(parent / 'missing'), 'TEMP': str(parent)},
                        {'TMPDIR': 'relative'}):
                with self.subTest(env=env), patch.dict(os.environ, env, clear=True), self.assertRaises(RuntimeError):
                    run.temporary_workspace(None)
            private = child / 'lg-qa-abcde123'
            private.mkdir(mode=0o700)
            with self.assertRaises(RuntimeError):
                run.private_workspace(alias / private.name, child)
            with self.assertRaises(RuntimeError):
                run.private_workspace(child, parent)
            private.chmod(0o755)
            with self.assertRaises(RuntimeError):
                run.private_workspace(private, child)

    def test_workspace_is_private_and_removed_under_requested_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            with run.temporary_workspace(tmp) as path:
                self.assertEqual(Path(path).parent.resolve(), Path(tmp).resolve())
                self.assertTrue(Path(path).is_dir())
            self.assertFalse(Path(path).exists())

    def test_bad_workspace_never_falls_back(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'file'
            file.touch()
            with patch.object(run.tempfile, 'TemporaryDirectory') as create:
                for value in ['', '.', str(file), str(Path(tmp) / 'absent')]:
                    with self.subTest(value=value), self.assertRaisesRegex(RuntimeError, '--work-root'):
                        run.temporary_workspace(value)
                create.assert_not_called()
                create.side_effect = PermissionError
                with self.assertRaises(PermissionError):
                    run.temporary_workspace(tmp)
                create.assert_called_once_with(prefix='lg-qa-', dir=str(Path(tmp).resolve()))

    def test_explicit_root_is_bound_to_the_private_archived_probe(self):
        # Stop at the browser import. No browser, database or network is needed.
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp).resolve() / 'runner with spaces'
            parent.mkdir()
            with run.temporary_workspace(str(parent)) as name:
                root = Path(name)
                (root / 'pg').mkdir()
                probe = root / 'admin/scripts/production-integration/probe.cjs'
                probe.parent.mkdir(parents=True)
                probe.write_bytes((run.HERE / probe.name).read_bytes())
                marker = root / 'run-proof'
                marker.write_text('b' * 64)
                marker.chmod(0o600)
                stop = root / 'boundary.cjs'
                stop.write_text("process.stdout.write('browser-import\\n'); throw Error('fixture boundary')")
                config = dict(workRoot=str(parent), pgdata=str(root / 'pg'), launcherPid=os.getpid(),
                              marker='b' * 64, playwright=str(stop))

                def reached(data, entry=probe, cwd=root, **override):
                    local = dict.fromkeys(('HOME', 'TMPDIR', 'TEMP', 'TMP'), str(root))
                    result = subprocess.run(['node', entry], input=json.dumps(data), text=True,
                                            cwd=cwd, env={**os.environ, **local, **override}, capture_output=True, check=False)
                    self.assertEqual(result.returncode, 1)
                    self.assertNotIn(data['marker'], result.stdout + result.stderr)
                    return result.stdout.startswith('browser-import\n')

                self.assertTrue(reached(config))
                self.assertFalse(reached(config, cwd=parent))
                self.assertFalse(reached(config, HOME=str(parent)))
                self.assertFalse(reached(config, TMPDIR=str(parent)))
                self.assertFalse(reached({k: v for k, v in config.items() if k != 'workRoot'}))
                self.assertFalse(reached(dict(config, workRoot=str(parent.parent))))
                self.assertFalse(reached(dict(config, workRoot=str(parent) + '/.')))
                self.assertFalse(reached(dict(config, workRoot=None)))
                alias = parent / 'alias'
                alias.symlink_to(root, target_is_directory=True)
                self.assertFalse(reached(dict(config, pgdata=str(alias / 'pg'))))
                self.assertFalse(reached(dict(config, pgdata=str(root / 'not-pg'))))
                self.assertFalse(reached(dict(config, launcherPid=0)))
                self.assertFalse(reached(dict(config, marker='c' * 64)))
                self.assertFalse(reached(config, run.HERE / probe.name))
                marker.chmod(0o644)
                self.assertFalse(reached(config))
                marker.chmod(0o600)
                root.chmod(0o755)
                self.assertFalse(reached(config))
                root.chmod(0o700)

    def test_ubuntu_pg16_installer_with_offline_packages(self):
        # Invoke the installer's main function with no network or package manager
        # on PATH. All package, download and build operations are shell doubles.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            directory = root / 'PG release' / 'bin'
            lib = directory.parent / 'lib'
            source = lib / 'pgxs' / 'src'
            tools = root / 'tools'
            for folder in (directory, source / 'makefiles', tools):
                folder.mkdir(parents=True)
            for tool in ('awk', 'mktemp', 'rm'):
                (tools / tool).symlink_to(shutil.which(tool, path=os.defpath))
            for program in ('postgres', 'initdb', 'pg_config', 'psql'):
                exe = directory / program
                exe.write_text(r"""#!/bin/sh
case "$1" in
  --bindir) echo "${BINDIR:-$BIN}" ;;
  --pkglibdir) echo "${PKGLIB:-$LIB}" ;;
  --pgxs) echo "${PGXS:-$LIB/pgxs/src/makefiles/pgxs.mk}" ;;
  --version)
    tool=${0##*/}
    if [ "$tool" = pg_config ]; then
      echo "PostgreSQL ${VERSION:-16.3} (Ubuntu 16.3-1)"
    else
      echo "$tool (PostgreSQL) 16.3 (Ubuntu 16.3-1)"
    fi ;;
  *) exit 2 ;;
esac
""")
                exe.chmod(0o700)
            pgxs = source / 'makefiles' / 'pgxs.mk'
            pgxs.touch()
            makefile = source / 'Makefile.global'
            for tool in ('clang-18', 'llvm-lto'):
                exe = tools / tool
                exe.write_text('#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "${0##*/}" >> "$TAPE"\n')
                exe.chmod(0o700)
            config = f'CLANG = {tools}/clang-18\nLLVM_BINPATH = {tools}\n'
            makefile.write_text(config)
            fixture = r"""
dpkg-query() {
  case "$1:$2" in
    -L:postgresql-16)
      echo "$BIN/postgres"
      if [[ -n "${DUPLICATE:-}" ]]; then echo "$BIN/postgres"; fi ;;
    -S:*/pg_config) echo "${OWNER:-postgresql-client-16}:amd64: $2" ;;
    -S:*/psql) echo "postgresql-client-16: $2" ;;
    -S:*/postgres|-S:*/initdb) echo "postgresql-16: $2" ;;
    -S:*/Makefile.global) echo "${GLOBAL_OWNER:-postgresql-client-16}: $2" ;;
    -S:*/pgxs.mk) echo "${PGXS_OWNER:-postgresql-client-16}: $2" ;;
    -S:*/clang-18) echo "${CLANG_OWNER:-clang-18}: $2" ;;
    -S:*/llvm-lto) echo "${LLVM_OWNER:-llvm-18}: $2" ;;
    -W:*)
      case "$3" in
        postgresql-16) echo "installed 16.3-1" ;;
        postgresql-client-16) echo "${CLIENT_STATUS:-installed 16.3-1}" ;;
        postgresql-server-dev-16) echo "${DEV_STATUS:-installed 16.3-1}" ;;
        *) return 1 ;;
      esac ;;
    *) return 1 ;;
  esac
}
sudo() {
  echo "mock $*" >> "$TAPE"
  case "$1:$2" in
    apt-get:update|apt-get:install|make:-C) return 0 ;;
    *) return 1 ;;
  esac
}
curl() {
  [[ "$PWD" == "$RUNNER_TEMP"/lg-vector.* && "$*" == *'/v0.8.7 -o source.tar.gz' ]] || return 1
  echo 'mock download' >> "$TAPE"
  : > source.tar.gz
}
sha256sum() {
  local line
  read -r line
  [[ "$*" == '-c -' && "$line" == 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85  source.tar.gz' ]] || return 1
  echo 'mock checksum' >> "$TAPE"
  [[ -z "${FAIL_HASH:-}" ]]
}
tar() { [[ "$*" == 'xzf source.tar.gz' && -f source.tar.gz ]]; }
make() {
  [[ "$1" == -C && "$2" == pgvector-0.8.7 && "$3" == "PG_CONFIG=$BIN/pg_config" && "$4" == 'OPTFLAGS=' ]] || return 1
  echo 'mock build' >> "$TAPE"
}
source "$1"
install_pgvector
"""
            output, tape = root / 'output', root / 'trace'

            def install(**overrides):
                output.write_text('')
                tape.write_text('')
                env = dict(PATH=str(tools), BIN=str(directory), LIB=str(lib),
                           RUNNER_TEMP=str(root), GITHUB_OUTPUT=str(output), GITHUB_ACTIONS='true',
                           RUNNER_OS='Linux', TAPE=str(tape), HOME=str(root))
                args = [shutil.which('bash', path=os.defpath), '-c', fixture, 'fixture',
                        run.HERE / 'install-pgvector-ci.sh']
                result = subprocess.run(args, cwd=root, env={**env, **overrides}, capture_output=True, text=True)
                self.assertFalse(list(root.glob('lg-vector.*')))
                return result

            def rejected(**overrides):
                result = install(**overrides)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertEqual(output.read_text(), '')
                self.assertNotIn('mock build', tape.read_text())
                if 'FAIL_HASH' not in overrides:
                    self.assertNotIn('mock download', tape.read_text())

            result = install()
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(output.read_text(), f'pg_bin={directory}\n')
            self.assertEqual(tape.read_text().splitlines(), [
                'mock apt-get update',
                'mock apt-get install -y postgresql-16 postgresql-client-16 postgresql-server-dev-16 build-essential',
                'mock apt-get install -y clang-18 llvm-18', 'clang-18', 'llvm-lto',
                'mock download', 'mock checksum', 'mock build',
                f'mock make -C pgvector-0.8.7 PG_CONFIG={directory}/pg_config OPTFLAGS= install'])
            for alt in (dict(GITHUB_ACTIONS='false'), dict(RUNNER_OS='macOS'), dict(VERSION='15.9'),
                        dict(VERSION='16.4'), dict(OWNER='unrelated'), dict(DUPLICATE='yes'), dict(BINDIR=tmp),
                        dict(CLIENT_STATUS='installed 16.2-1'), dict(CLIENT_STATUS='config-files 16.3-1'),
                        dict(PGXS_OWNER='postgresql-server-dev-16', DEV_STATUS='installed 16.2-1'),
                        dict(PGXS=str(makefile)), dict(PKGLIB=tmp), dict(PGXS_OWNER='unrelated'),
                        dict(GLOBAL_OWNER='postgresql-client-15'), dict(CLANG_OWNER='clang-17'),
                        dict(LLVM_OWNER='llvm-17'), dict(FAIL_HASH='yes')):
                with self.subTest(alt=alt):
                    rejected(**alt)
            makefile.write_text(config + 'CLANG = /invalid/clang-17\n')
            rejected()
            makefile.write_text(config)
            compiler = tools / 'clang-18'
            compiler.chmod(0o600)
            rejected()
            compiler.chmod(0o700)
            pgxs.unlink()
            rejected()
            pgxs.symlink_to(makefile)
            rejected()
            pgxs.unlink()
            pgxs.touch()
            binary = directory / 'pg_config'
            binary.chmod(0o600)
            rejected()
            binary.unlink()
            rejected()
            binary.symlink_to(directory / 'postgres')
            rejected()

    def test_mismatched_checkout_never_archives(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / 'checkout'
            with self.assertRaisesRegex(RuntimeError, 'checkout HEAD'):
                run.archive(run.HERE, '0' * 40, dest, {'PATH': os.defpath})
            self.assertFalse(dest.exists())

    def test_wrong_database_and_incomplete_pairs_are_rejected_without_echo(self):
        args = [sys.executable, '-B', run.__file__, '--admin', '.', '--admin-sha', '0' * 40, '--pg-bin', '.']
        for extra, env, code in [
            (['--admin-only'], {'DATABASE_URL': 'hidden-value'}, 1),
            (['--admin-only', '--database-url', 'hidden-value'], {}, 2),
            (['--portal', 'hidden-value'], {}, 2),
            (['--admin-only', '--portal-sha', 'hidden-value'], {}, 2),
        ]:
            result = subprocess.run(args + extra, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, code)
            self.assertNotIn('hidden-value', result.stdout + result.stderr)

    def test_runtime_identity_requires_the_expected_private_health_endpoint(self):
        expected = {'service': 'learning-guide', 'buildCommit': 'a' * 40,
                    'archiveDigest': 'b' * 64, 'buildId': 'build-1'}
        with patch.object(run.http.client, 'HTTPConnection') as connect:
            connection = connect.return_value
            response = connection.getresponse.return_value
            response.status = 503
            response.read.return_value = json.dumps({**expected, 'ready': False}).encode()
            run.verify_runtime_identity(49123, expected, (200, 503))
            connect.assert_called_once_with('127.0.0.1', 49123, timeout=2)
            connection.request.assert_called_once_with('GET', '/api/health')
            connection.close.assert_called_once()

    def test_admin_runtime_identity_requires_a_successful_local_envelope(self):
        expected = {'service': 'learning-guide-admin', 'buildCommit': 'c' * 40}
        data = {**expected, 'status': 'ok', 'environment': 'LOCAL'}
        envelope = {'success': True, 'error': None, 'message': '操作成功', 'data': data}
        with patch.object(run.http.client, 'HTTPConnection') as connect:
            response = connect.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps(envelope).encode()
            run.verify_runtime_identity(49123, expected)
            connect.assert_called_once_with('127.0.0.1', 49123, timeout=2)
            connect.return_value.request.assert_called_once_with('GET', '/api/health')
            response.read.assert_called_once_with(16 * 1024 + 1)
            connect.return_value.close.assert_called_once()

        invalid = [
            None, [], {}, data, {**data, **envelope},
            {**envelope, 'success': False}, {**envelope, 'success': 1},
            {**envelope, 'error': {}}, {**envelope, 'data': None}, {**envelope, 'data': []},
            {k: v for k, v in envelope.items() if k != 'error'},
            {k: v for k, v in envelope.items() if k != 'success'},
            {k: v for k, v in envelope.items() if k != 'data'},
            {**expected, **envelope, 'data': {**data, 'buildCommit': 'd' * 40}},
        ]
        for key, value in [('service', 'learning-guide'), ('status', 'error'), ('environment', 'DEV'),
                           ('buildCommit', 'd' * 40), ('buildCommit', 'c' * 7), ('buildCommit', None)]:
            invalid.append({**envelope, 'data': {**data, key: value}})
            invalid.append({**envelope, 'data': {k: v for k, v in data.items() if k != key}})
        for status, payload in [(503, envelope), *((200, bad) for bad in invalid)]:
            with self.subTest(status=status, payload=payload):
                with patch.object(run.http.client, 'HTTPConnection') as connect:
                    response = connect.return_value.getresponse.return_value
                    response.status = status
                    response.read.return_value = json.dumps(payload).encode()
                    with self.assertRaisesRegex(RuntimeError, 'runtime (build identity|health)'):
                        run.verify_runtime_identity(49123, expected, (200, 503))
                    connect.return_value.close.assert_called_once()

    def test_runtime_identity_rejects_wrong_builds_and_missing_identity(self):
        portal = {'service': 'learning-guide', 'buildCommit': 'a' * 40,
                  'archiveDigest': 'b' * 64, 'buildId': 'build-1'}
        admin = {'service': 'learning-guide-admin', 'buildCommit': 'c' * 40}
        examples = (
            (portal, 200, {'success': True, 'data': portal, 'error': None}),
            (portal, 200, {**portal, 'buildCommit': 'd' * 40}),
            (portal, 200, {**portal, 'archiveDigest': 'e' * 64}),
            (portal, 200, {**portal, 'buildId': 'older-build'}),
            (portal, 200, {'service': portal['service'], 'buildCommit': portal['buildCommit']}),
            (admin, 200, {**admin, 'buildCommit': 'd' * 40}),
            (admin, 200, {'status': 'ok'}),
            (admin, 503, admin),
        )
        for expected, status, payload in examples:
            with self.subTest(expected=expected, status=status, payload=payload):
                with patch.object(run.http.client, 'HTTPConnection') as connect:
                    response = connect.return_value.getresponse.return_value
                    response.status = status
                    response.read.return_value = json.dumps(payload).encode()
                    with self.assertRaisesRegex(RuntimeError, 'runtime (build identity|health)'):
                        run.verify_runtime_identity(49123, expected)
                    connect.return_value.close.assert_called_once()

    def test_tap_requires_passes_and_no_skips(self):
        good = '# tests 2\n# pass 2\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n'
        self.assertEqual(run.count_passing_tests(good), 2)
        for bad in ['', good.replace('2', '0'), good.replace('pass 2', 'pass 1'),
                    good.replace('skipped 0', 'skipped 1'), good.replace('todo 0', 'todo 1')]:
            with self.assertRaises(RuntimeError):
                run.count_passing_tests(bad)

    def test_course_e2e_requires_all_original_suites_and_only_passing_assertions(self):
        server = Path('/temporary/server')
        suites = [
            'test/commerce-courses-workflow.e2e-spec.ts', 'test/course-write.e2e-spec.ts',
            'test/publishing-lifecycle-races.e2e-spec.ts', 'test/course-readings.e2e-spec.ts',
            'test/course-study-points.e2e-spec.ts',
            'test/course-text-points.e2e-spec.ts',
            'test/course-package-qa-20261120.e2e-spec.ts',
            'test/course-information.e2e-spec.ts',
            'test/course-editor-persistence.e2e-spec.ts',
            'test/course-exhibits.e2e-spec.ts',
            'test/course-code-upgrade.e2e-spec.ts',
            'test/course-lessons.e2e-spec.ts',
            'test/course-package-learning-point-identity.e2e-spec.ts',
        ]
        self.assertEqual(list(run.COURSE_E2E), suites)
        report = {
            'success': True, 'wasInterrupted': False, 'numTotalTestSuites': len(suites), 'numPassedTestSuites': len(suites),
            'numTotalTests': len(suites), 'numPassedTests': len(suites), 'numFailedTests': 0, 'numFailedTestSuites': 0,
            'numPendingTestSuites': 0, 'numPendingTests': 0, 'numTodoTests': 0, 'numRuntimeErrorTestSuites': 0,
            'testResults': [{'name': str(server / path), 'status': 'passed',
                             'assertionResults': [{'status': 'passed'}]} for path in suites],
        }
        self.assertEqual(run.count_course_e2e(report, server), len(suites))

        text_points = str(server / 'test/course-text-points.e2e-spec.ts')
        without_text_points = {
            **report,
            **{key: len(suites) - 1 for key in ('numTotalTestSuites', 'numPassedTestSuites',
                                               'numTotalTests', 'numPassedTests')},
            'testResults': [suite for suite in report['testResults'] if suite['name'] != text_points],
        }
        with self.assertRaises(RuntimeError) as missing:
            run.count_course_e2e(without_text_points, server)
        self.assertIn(f'missing Jest suite: {text_points}', str(missing.exception.__cause__))

        for key, value in [('success', False), ('wasInterrupted', True), ('numTotalTestSuites', 3),
                           ('numPassedTests', 0), ('numTodoTests', 1), ('numPendingTests', 1),
                           ('numFailedTests', 1), ('numFailedTestSuites', 1), ('numRuntimeErrorTestSuites', 1),
                           ('testResults', []), ('testResults', report['testResults'][:-1])]:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                run.count_course_e2e({**report, key: value}, server)
        for mutation in [{'name': str(server / suites[1])}, {'name': '/elsewhere/' + suites[0]},
                         {'status': 'failed'}, {'assertionResults': []},
                         *[{'assertionResults': [{'status': value}]} for value in ('pending', 'failed', 'todo', 'skipped')]]:
            bad = copy.deepcopy(report)
            bad['testResults'][0].update(mutation)
            with self.subTest(mutation=mutation), self.assertRaises(RuntimeError):
                run.count_course_e2e(bad, server)

        with self.assertRaisesRegex(RuntimeError, 'missing, failed or incomplete course E2E tests'):
            run.count_course_e2e({}, server)

    def test_server_jest_cli_requires_both_roots_and_reports_skipped_assertions(self):
        with tempfile.TemporaryDirectory() as tmp:
            server = Path(tmp) / 'server'
            alias = Path(tmp) / 'alias'
            specs = ['src/nested/files.spec.ts', 'eval/answers.spec.ts']
            for name in [*specs, 'src/helper.ts', 'test/other.e2e-spec.ts']:
                file = server / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.touch()
            alias.symlink_to(server, target_is_directory=True)
            report = {
                'success': True, 'wasInterrupted': False,
                'numTotalTestSuites': 2, 'numPassedTestSuites': 2, 'numFailedTestSuites': 0,
                'numPendingTestSuites': 0, 'numRuntimeErrorTestSuites': 0,
                'numTotalTests': 3, 'numPassedTests': 3, 'numFailedTests': 0,
                'numPendingTests': 0, 'numTodoTests': 0,
                'testResults': [
                    {'name': str(alias / specs[0]), 'status': 'passed',
                     'assertionResults': [{'status': 'passed'}, {'fullName': 'convert legacy doc', 'status': 'passed'}]},
                    {'name': str(server / specs[1]), 'status': 'passed', 'assertionResults': [{'status': 'passed'}]},
                ],
            }
            output = server / 'jest.json'

            def invoke(*options):
                return subprocess.run([sys.executable, '-B', run.HERE / 'check_server_jest.py', *options, output.name],
                                      cwd=server, capture_output=True, text=True)

            def reject(bad, diagnostic):
                output.write_text(json.dumps(bad))
                result = invoke()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(diagnostic, result.stderr)
                self.assertNotIn('Traceback', result.stderr)

            output.write_text(json.dumps(report))
            good = invoke()
            self.assertEqual(good.returncode, 0, good.stderr)
            self.assertIn('2 suites, 3 passed', good.stdout)

            # Upgrade discovery is intentionally independent of Jest's src/eval roots.
            upgrades = json.loads(json.dumps(report))
            for result, filename in zip(upgrades['testResults'], (
                    'course-migrations.e2e-spec.ts', 'course-delivery-heads-migration.e2e-spec.ts')):
                path = server / 'test' / filename
                path.touch()
                result['name'] = str(path)
            output.write_text(json.dumps(upgrades))
            self.assertEqual(invoke('--upgrades').returncode, 0)
            upgrades['testResults'][1]['assertionResults'][0]['status'] = 'pending'
            output.write_text(json.dumps(upgrades))
            self.assertNotEqual(invoke('--upgrades').returncode, 0)
            upgrades['testResults'].pop()
            output.write_text(json.dumps(upgrades))
            self.assertNotEqual(invoke('--upgrades').returncode, 0)
            output.write_text(json.dumps(report))
            for status in ('pending', 'skipped', 'todo', 'failed', 'disabled'):
                bad = copy.deepcopy(report)
                bad['testResults'][0]['assertionResults'][1]['status'] = status
                with self.subTest(status=status):
                    reject(bad, 'convert legacy doc')
            for changes, diagnostic in [
                ({'wasInterrupted': True}, 'interrupted'), ({'success': False}, 'success'),
                ({'numTotalTests': 4}, 'numTotalTests'), ({'numPassedTests': True}, 'numPassedTests'),
                ({'numPendingTestSuites': 1}, 'numPendingTestSuites'), ({'numTodoTests': 1}, 'numTodoTests'),
                ({'testResults': []}, 'missing'),
                ({'testResults': report['testResults'][:1], 'numTotalTestSuites': 1, 'numPassedTestSuites': 1,
                  'numTotalTests': 2, 'numPassedTests': 2}, specs[1]),
            ]:
                with self.subTest(diagnostic=diagnostic):
                    reject({**report, **changes}, diagnostic)
            for changes, diagnostic in [
                ({'name': str(server / specs[0])}, 'duplicate'),
                ({'name': str(server / 'test/other.e2e-spec.ts')}, 'unexpected'),
                ({'status': 'failed'}, specs[1]), ({'assertionResults': []}, specs[1]),
            ]:
                bad = copy.deepcopy(report)
                bad['testResults'][1].update(changes)
                with self.subTest(diagnostic=diagnostic):
                    reject(bad, diagnostic)
            output.unlink()
            self.assertNotEqual(invoke().returncode, 0)
            output.write_text('{')
            self.assertNotEqual(invoke().returncode, 0)
            for name in specs:
                (server / name).unlink()
            reject(report, 'no expected')

    def test_course_e2e_uses_its_own_roots_and_does_not_accept_a_missing_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            server = root / 'admin/server'
            def invoke(command, extra, cwd, timeout):
                self.assertEqual(cwd, server)
                self.assertEqual(command[:7], ['npm', 'run', 'test:e2e', '--', '--runInBand', '--ci', '--runTestsByPath'])
                self.assertEqual(command[7:7+len(run.COURSE_E2E)], list(run.COURSE_E2E))
                self.assertIn('--json', command)
                self.assertEqual(extra['DATABASE_URL'], 'isolated')
                self.assertEqual(extra['HELPDESK_TEST_DATABASE_URL'], 'isolated')
                for key in ('COURSE_MEDIA_ROOT', 'COURSE_PACKAGE_ROOT'):
                    path = Path(extra[key])
                    self.assertTrue(path.is_relative_to(root) and path.is_dir() and not list(path.iterdir()))
                self.assertNotEqual(extra['COURSE_MEDIA_ROOT'], extra['COURSE_PACKAGE_ROOT'])
            with self.assertRaises(RuntimeError):
                run.run_course_e2e(invoke, 'npm', server, root, 'isolated')

    def test_original_migrations_are_bound_by_name_and_content(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            file = root / 'server/prisma/migrations/a/migration.sql'
            file.parent.mkdir(parents=True)
            with self.assertRaises(RuntimeError):
                run.migration_manifest(root)
            file.write_bytes(b'SELECT 1;')
            before = run.migration_manifest(root)
            file.write_bytes(b'SELECT 2;')
            self.assertNotEqual(run.migration_manifest(root), before)
            self.assertTrue(before[0].startswith('a|'))

    def test_relative_hong_kong_window_spans_calendar_years(self):
        windows = run.expected_summary(datetime.date(2027, 1, 1))['windows']
        self.assertEqual([w['startDate'] for w in windows], ['2026-12-31', '2026-12-25', '2026-12-02'])
        self.assertTrue(all(w['endDate'] == '2026-12-31' for w in windows))


if __name__ == '__main__':
    unittest.main()
