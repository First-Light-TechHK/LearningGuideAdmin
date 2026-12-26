# Production integration

From the Admin checkout, with Node 22 and npm on PATH, Git, Python 3.10+,
OpenSSL and a complete PostgreSQL 16 installation with pgvector 0.8.7:

```sh
python3 -B scripts/production-integration/run.py \
  --admin . --admin-sha "$(git rev-parse HEAD)" \
  --portal "$PORTAL" --portal-sha "$(git -C "$PORTAL" rev-parse HEAD)" \
  --pg-bin "$PG16_BIN"
```

Set PORTAL to a trusted local LearningGuidePortal checkout and PG16_BIN to
the PostgreSQL binary directory. Use a clean shell without database settings.
No existing server, database URL, cloud secrets, deployed applications, course
packages or real users are needed. Dependency and browser installation can use
the network. The apps use isolated configuration and loopback only.

For the Admin transaction and browser suite alone, run the same command with
`--admin-only` in place of both Portal arguments. Omitting either checkout
argument from paired mode is an error. A paired run additionally requires
`tests/production-reporting/contract.cjs` at the selected Portal commit.

The runner verifies each full SHA against HEAD and uses Git archives, including
the probes and database tests, even with shallow checkouts. Uncommitted files
are excluded. The launcher itself must match its archived copy. Each app runs
npm ci and a production build. Build commits and source digests must match
the pristine archives. Admin generates Prisma and applies all original migrations
independently to two empty databases. For each database the runner compares
successful migration names and checksums against Git and exercises the vector
extension with a live query.

Paired mode checks every system notification against the pinned Portal templates.
The Admin English name, trigger, recipient and frequency must match the seed.
Chinese must be translated for all four fields. The result includes
`notificationCatalogueTests`. To see the failing template and field locally,
run `node --experimental-strip-types --test <admin>/scripts/production-integration/notification-catalogue.test.mjs`
from the Portal checkout with Node 22.

Paired mode runs `scripts/check-lesson-delivery.cjs` from the installed Portal
directory. It compares the two delivery contracts and follows both languages
from the publication check through the Portal reader, including legacy rows.
It also exercises real Admin pagination and Portal catalogue readers over
controlled in-memory transport, covering partial pages, recovery, withdrawal
and legacy failure. A republished lesson must retain its original text anchors
in both languages after renumbering. At least eleven tests must pass.
A missing, failed or skipped case fails the run. The result includes `lessonDeliveryTests`.

Both modes run eleven Nest E2E suites in the dedicated test
database with private media and package directories. These fixtures provision
employees and must stay separate from the browser's first-login setup.
The command in the archived server directory is

```sh
npm run test:e2e -- --runInBand --ci --runTestsByPath \
  test/commerce-courses-workflow.e2e-spec.ts test/course-write.e2e-spec.ts \
  test/publishing-lifecycle-races.e2e-spec.ts test/course-readings.e2e-spec.ts \
  test/course-study-points.e2e-spec.ts \
  test/course-package-qa-20261120.e2e-spec.ts test/course-information.e2e-spec.ts \
  test/course-editor-persistence.e2e-spec.ts \
  test/course-exhibits.e2e-spec.ts \
  test/course-code-upgrade.e2e-spec.ts \
  test/course-package-learning-point-identity.e2e-spec.ts \
  --json --outputFile "$PRIVATE_REPORT"
```

The editor persistence suite checks bilingual overview limits, atomic rejection,
chunk recovery, repeated completion and lesson video readback against PostgreSQL.
The runner requires a successful process, exactly these eleven report paths,
nonempty passing assertions in every suite and matching Jest totals. Missing,
duplicate, interrupted, failed, pending, skipped and todo results fail the run.
The temporary report stays private. The summary includes only the additional
counts `courseE2eSuites` and `courseE2eTests`.

The course suite runs `server/test/study-save.pg.test.cjs` against the
other migrated Admin database and rejects missing, skipped and failed tests. It starts
Nest and the built Vite client over temporary local TLS. Two Chromium pages
share one signed-in employee. The first save commits, then the browser loses
the response. A retry must reuse the same operation and leave a single receipt.
The second page must retain its draft after HTTP 412. After explicit conflict
resolution, a late replay and changed-payload retry must leave the resolved
title intact. Anonymous requests must be rejected. After the same employee's
edit permission is revoked, reading stays available but neither a replay nor a
new save may succeed. Independent pages and database reads verify persisted outcomes.

The paired suite adds production Next and a separate database. The Portal
reporting contract checks the ingestion endpoint and stored rows, Hong Kong
calendar windows, stable course IDs, verified zero, unavailable data and loss
of both sources. The Admin probe compares the forwarded HTTP data and checks
Chromium rendering, anonymous access and a restricted employee.

Only allowlisted summaries are printed. Working directories, credentials,
TLS keys and logs are private to each run and removed on normal and handled
interrupt exits. A machine crash or SIGKILL can leave files in the system
temporary directory. Do not reuse a partially completed cluster. A Hong Kong
midnight crossing invalidates the run.

## CI and trust

`Production integration` runs the paired suite on every Admin push and pull
request. It checks out the triggering Admin commit, reads `portal.sha` and
fetches only that exact public Portal commit without credentials. This works
with shallow Git histories. An unavailable pin or missing contract fails CI.
The repository name is fixed and neither checkout persists credentials.
No service secret, personal token, cloud account or deployment is required.

Portal runs the HTTP suite independently on its own pushes and pull requests.
To advance the pairing, review and publish the Portal commit first, then update
`portal.sha` in an Admin PR. To test a reviewed alternative without changing
the pin, use **Run workflow** on the Admin default branch with a full lowercase
Portal SHA. Local runs always take explicit SHAs and support pre-publication
testing. Run only trusted source from both projects.

A Portal push does not change this pairing. For a change spanning both
repositories, compare the Portal SHA in the passing paired result with
`portal.sha` before merging the Admin change. Local unstaged files and
unpublished test snapshots are never part of a push-triggered pairing.

The Ubuntu CI provisioning script installs a checksum-verified version of
pgvector on the disposable runner. Do not run it on a developer machine.
The runner's `--install-browser-deps` flag is for disposable Linux CI only.
Run `python3 -B scripts/production-integration/test_runner.py` for guard tests.
