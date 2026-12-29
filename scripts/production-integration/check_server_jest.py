"""Verify a full server Jest run from the server working directory."""
import argparse
from pathlib import Path

from run import check, count_jest, load


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('report', type=Path)
    parser.add_argument('--upgrades', action='store_true', help='verify the two independent migration suites')
    args = parser.parse_args()
    try:
        # Discover independently of Jest so a narrowed test command cannot pass.
        if args.upgrades:
            expected = [Path('test/course-migrations.e2e-spec.ts'),
                        Path('test/course-delivery-heads-migration.e2e-spec.ts')]
            for suite in expected:
                check(suite.is_file(), f'missing server upgrade suite: {suite}')
        else:
            expected = []
            for root in (Path('src'), Path('eval')):
                check(root.is_dir(), f'missing server Jest root: {root}')
                expected.extend(file for file in root.rglob('*.spec.ts') if file.is_file())
        passed = count_jest(load(args.report), expected, normalize=lambda path: Path(path).resolve())
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f'Server Jest verification failed: {error}\n')
    print(f'Server Jest: {len(expected)} suites, {passed} passed, no skipped tests')


if __name__ == '__main__':
    main()
