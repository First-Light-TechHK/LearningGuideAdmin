"""Local guard tests, including failure paths that must never become 'skipped'."""
import copy
import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import run


class RunnerTest(unittest.TestCase):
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
            'test/course-package-qa-20261120.e2e-spec.ts',
            'test/course-information.e2e-spec.ts',
            'test/course-editor-persistence.e2e-spec.ts',
            'test/course-exhibits.e2e-spec.ts',
            'test/course-code-upgrade.e2e-spec.ts',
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

            def invoke():
                return subprocess.run([sys.executable, '-B', run.HERE / 'check_server_jest.py', output.name],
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
