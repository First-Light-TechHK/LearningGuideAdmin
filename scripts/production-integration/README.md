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
the pristine archives. Admin generates Prisma, applies the original migrations
to a new database and compares all successful migration names and checksums
against Git. The vector extension is exercised with a live query.

The course suite runs `server/test/study-save.pg.test.cjs` against the
migrated database and rejects missing, skipped and failed tests. It starts
Nest and the built Vite client over temporary local TLS. Two Chromium pages
share one signed-in employee. The first save commits, then the browser loses
the response. A retry must reuse the same operation and leave a single receipt.
The second page must retain its draft after HTTP 412. After explicit conflict
resolution, a late replay and changed-payload retry must leave the resolved
title intact. Independent pages and database reads verify persisted outcomes.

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

`Production integration` runs the Admin-only suite on push and pull request.
Portal runs its production report checks independently on both events. Neither
automatic job needs cross-repository access.

For a reviewed pair, use **Run workflow** on Admin's default branch and supply
the complete lowercase Portal SHA. The Admin side is the triggering commit.
A maintainer must already have authorized `LG_PORTAL_CONTENTS_READ`, a company
credential scoped to read Portal contents only. No credential is provisioned by
this code. The dispatch fails explicitly if the authorization is absent. Only
the Portal checkout step receives that credential and neither checkout persists
credentials. A local paired run is available without this setup. Dispatch is
never triggered by a pull request. Run only reviewed source from both projects.

The Ubuntu CI provisioning script installs a checksum-verified version of
pgvector on the disposable runner. Do not run it on a developer machine.
The runner's `--install-browser-deps` flag is for disposable Linux CI only.
Run `python3 -B scripts/production-integration/test_runner.py` for guard tests.
