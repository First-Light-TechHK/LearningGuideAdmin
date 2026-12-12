"""Local guard tests, including failure paths that must never become 'skipped'."""
import datetime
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
