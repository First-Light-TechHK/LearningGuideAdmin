import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// CI must actually run the HelpDesk suites: the client node:test files and the server
// PostgreSQL specs (they skip without HELPDESK_TEST_DATABASE_URL). Job names stay as they
// are because dev-deploy.yml waits for the "CI" workflow and branch protection names them.
const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** The text of one job: from "  <id>:" up to the next job at the same indent. */
function job(id) {
  const start = workflow.indexOf(`\n  ${id}:\n`);
  assert.ok(start >= 0, `job ${id} missing`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test("job names are unchanged", () => {
  assert.match(job("server"), /\n {4}name: Server build and test\n/);
  assert.match(job("client"), /\n {4}name: Client build\n/);
});

test("Overlay pairs Portal once for ordinary CI and keeps manual checks separate", () => {
  const workflows = new URL("../.github/workflows/", import.meta.url);
  const paired = readFileSync(new URL("production-integration.yml", workflows), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /^name: CI$/m);
  // DEV selects the literal name CI from the runs API. Keep its default run name.
  assert.doesNotMatch(workflow, /^run-name\s*:/m);
  assert.match(workflow, /^  push:$/m);
  assert.match(workflow, /^  pull_request:$/m);
  assert.doesNotMatch(workflow, /workflow_dispatch:/);
  assert.match(job("integration"), /^    uses: \.\/\.github\/workflows\/production-integration\.yml$/m);
  assert.doesNotMatch(job("integration"), /^    if:/m);
  assert.match(paired, /^name: Production integration$/m);
  assert.match(paired, /^  workflow_call:$/m);
  assert.match(paired, /^  workflow_dispatch:$/m);
  assert.doesNotMatch(paired, /^  (push|pull_request):/m);
  assert.match(paired, /^    name: Paired production regression$/m);
  assert.ok(paired.includes('PORTAL_SHA: ${{ steps.portal.outputs.sha }}'));
  assert.ok(paired.includes('--admin-sha "$GITHUB_SHA"'));
  assert.ok(paired.includes('--portal-sha "$PORTAL_SHA"'));
  assert.match(paired, /if-no-files-found: error/);
  const all = readdirSync(workflows).filter(file => /\.ya?ml$/.test(file))
    .map(file => readFileSync(new URL(file, workflows), "utf8")).join("\n");
  assert.equal(all.match(/uses: \.\/\.github\/workflows\/production-integration\.yml/g)?.length, 1);
  assert.equal(all.match(/production-integration\/run\.py/g)?.length, 1);
});

test("the client job runs the client tests after the build", () => {
  const client = job("client");
  const build = client.indexOf("- run: npm run build");
  const tests = client.indexOf("- run: npm test");
  assert.ok(build > 0, "client build step missing");
  assert.ok(tests > build, "client job must run npm test after npm run build");
});

function serverTestStep() {
  const step = job("server").split(/\n {6}- /).find(step => step.includes("npm test -- --runInBand"));
  assert.ok(step, "full server Jest run missing");
  return step;
}

function verifyServerGates(server) {
  const steps = server.split(/\n {6}- /);
  const selection = steps.find(step => /^\s*id:\s*migrations\s*$/m.test(step));
  const architecture = steps.find(step => step.includes("scripts/check-architecture.mjs"));
  const upgrades = steps.find(step => step.includes("check_server_jest.py --upgrades"));
  const units = steps.find(step => step.includes("npm test -- --runInBand"));
  assert.ok(selection && architecture && upgrades && units);
  assert.ok(steps.indexOf(selection) < steps.indexOf(upgrades));
  for (const step of [selection, architecture, units, upgrades]) {
    assert.doesNotMatch(step, /continue-on-error:\s*true|--passWithNoTests|\|\|\s*true/);
    if (step !== upgrades) assert.doesNotMatch(step, /^\s*if:/m);
  }
  assert.match(architecture, /^\s*node\s+--test\s+scripts\/check-architecture\.test\.mjs\s*$/m);
  assert.match(architecture, /^\s*node\s+scripts\/check-architecture\.mjs\s*$/m);
  // Missing output must not silently disable this step.
  const condition = upgrades.match(/^\s*if:\s*(.+)$/m)?.[1].replace(/\$\{\{|\}\}|\s/g, "");
  assert.equal(condition, "steps.migrations.outputs.upgrades!='false'");
  assert.match(upgrades, /^\s*npm run test:e2e\b/m);
  assert.match(upgrades, /^\s*python3\b.*check_server_jest\.py --upgrades\s+"\$report"/m);
  for (const name of ["course-migrations", "course-delivery-heads-migration"]) {
    assert.ok(upgrades.includes('test/' + name + '.e2e-spec.ts'));
  }
  return selection;
}

test("server CI fails closed on missing selection, disabled checks and missing verification", () => {
  const server = job("server");
  verifyServerGates(server);
  for (const changed of [
    server.replace("id: migrations", "id: renamed"),
    server.replace(/if:[^\n]*steps\.migrations[^\n]*/, "if: false"),
    server.replace("node --test scripts/check-architecture.test.mjs", "# node --test scripts/check-architecture.test.mjs"),
    server.replace("node scripts/check-architecture.mjs", "# node scripts/check-architecture.mjs"),
    server.replace("check_server_jest.py --upgrades", "check_server_jest.py"),
    server.replace("test/course-migrations.e2e-spec.ts", ""),
  ]) assert.throws(() => verifyServerGates(changed), assert.AssertionError);
});

test("the server job runs the HelpDesk PostgreSQL specs against a postgres service", () => {
  const server = job("server");
  assert.match(server, /\n {4}services:\n {6}postgres:\n {8}image: pgvector\/pgvector:\d+\.\d+\.\d+-pg16@sha256:[a-f0-9]{64}\n/);
  assert.match(server, /--health-cmd pg_isready/);
  assert.match(server, /- 5432:5432/);
  assert.doesNotMatch(server, /--passWithNoTests/);
  assert.match(
    serverTestStep(),
    /\n {8}env:\n {10}HELPDESK_TEST_DATABASE_URL: postgresql:\/\/postgres:postgres@localhost:5432\/helpdesk_test\n/,
  );
  assert.match(server, /POSTGRES_DB: helpdesk_test/);
});

test("server migrations and non-HelpDesk specs use a separate database in the disposable service", () => {
  const step = serverTestStep();
  assert.ok(step.includes('POSTGRES_CONTAINER: ${{ job.services.postgres.id }}'));
  assert.doesNotMatch(step, /secrets\./);
  for (const name of ["DATABASE_URL", "RELEASE_WORKSPACE_TEST_DATABASE_URL", "PROFESSOR_QA_TEST_DATABASE_URL"]) {
    assert.ok(step.includes(`\n          ${name}: postgresql://postgres:postgres@127.0.0.1:5432/admin_jest\n`), name);
  }
  const create = step.indexOf('docker exec "$POSTGRES_CONTAINER" createdb -U postgres admin_jest');
  const migrate = step.indexOf("npx --no-install prisma migrate deploy");
  assert.ok(create >= 0 && migrate > create && step.indexOf("npm test -- --runInBand") > migrate);
});

// v5 Part G5: a free gate (no model, no key) for the data flywheel. It runs the retrieval-only
// eval over the FAQ library and the accepted regression cases (recall@8 >= 95%), the guard
// corpus (answers and gap labels) and the PII scrubber corpus shared with Portal, with CI=true
// so a missing database fails instead of skipping.
test("the HelpDesk eval gate job runs the free retrieval, guard and scrubber corpus specs against postgres", () => {
  const gate = job("helpdesk-eval");
  assert.match(gate, /\n {4}name: HelpDesk eval gate\n/);
  assert.match(gate, /\n {4}services:\n {6}postgres:\n {8}image: postgres:16\n/);
  for (const spec of [
    "src/backoffice/tests/helpdesk-eval-gate.pg.spec.ts",
    "src/ai/helpdesk/workflow/guard.spec.ts",
    "src/ai/helpdesk/flywheel/gap-labeller.spec.ts",
    "src/backoffice/tests/helpdesk-pii-corpus.spec.ts",
  ])
    assert.ok(gate.includes(spec), `${spec} missing from the eval gate`);
  assert.match(gate, /CI: "true"/);
  assert.match(
    gate,
    /HELPDESK_TEST_DATABASE_URL: postgresql:\/\/postgres:postgres@localhost:5432\/helpdesk_test/,
  );
  // free: never a model key in this job
  assert.doesNotMatch(gate, /OPENROUTER_API_KEY|secrets\./);
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "admin-ci-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the actual server Jest command rejects an empty tree and checks a fresh report for every run", (t) => {
  const rootDir = scratch(t);
  const step = serverTestStep();
  const commands = step.trimEnd().split("\n").slice(-3).map(line => line.trim());
  assert.deepEqual(commands, [
    'report=$(mktemp "$RUNNER_TEMP/admin-jest.XXXXXXXX")',
    'npm test -- --runInBand --json --outputFile="$report"',
    'python3 -B ../scripts/production-integration/check_server_jest.py "$report"',
  ]);
  const reports = scratch(t);
  const run = () => spawnSync("bash", ["-eu", "-c", `${commands[0]}\n${commands[1]} --config "$1"`, "jest-fixture", JSON.stringify({ rootDir })], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, FORCE_COLOR: "0", RUNNER_TEMP: reports },
    encoding: "utf8",
  });
  const empty = run();
  assert.equal(empty.status, 1);
  assert.match(empty.stdout + empty.stderr, /No tests found/);
  const [previous] = readdirSync(reports);
  assert.ok(previous);
  writeFileSync(join(reports, previous), "stale report");
  writeFileSync(join(rootDir, "discovered.spec.js"), 'test("discovered", () => expect(1).toBe(1));');
  const discovered = run();
  assert.equal(discovered.status, 0, discovered.stdout + discovered.stderr);
  assert.match(discovered.stdout + discovered.stderr, /1 passed/);
  assert.equal(readFileSync(join(reports, previous), "utf8"), "stale report");
  const files = readdirSync(reports).filter(file => file !== previous);
  assert.equal(files.length, 1);
  const report = JSON.parse(readFileSync(join(reports, files[0]), "utf8"));
  assert.equal(report.numPassedTests, 1);
  assert.equal(report.testResults[0].assertionResults[0].title, "discovered");
});

function gitFixture(t) {
  const cwd = scratch(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "--quiet", "--initial-branch=dev");
  const commit = (file, content) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), content);
    git("add", file);
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "commit.gpgSign=false", "commit", "-qm", file);
    return git("rev-parse", "HEAD");
  };
  return { cwd, git, commit };
}

test("migration selection checks actual changes and only accepts an absent base on a new ref", t => {
  const selection = verifyServerGates(job("server"));
  const script = selection.split("run: |\n")[1];
  const { cwd, git, commit } = gitFixture(t);
  const output = join(cwd, "step-output");
  function run(base, event = "push", ref = "refs/heads/feature") {
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-c", script], {
      cwd, encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref,
        GITHUB_REF_PROTECTED: "false", GITHUB_OUTPUT: output, BASE: base },
    });
    assert.ifError(result.error);
    const line = readFileSync(output, "utf8").trim();
    if (result.status === 0) return line;
    assert.equal(line, "");
    return null;
  }
  const sql = "server/prisma/migrations/001/migration.sql";
  const base = commit(sql, "SELECT 1;");
  const docs = commit("docs/guide.md", "notes");
  assert.equal(run("0".repeat(40)), "upgrades=true");
  assert.equal(run("0".repeat(40), "pull_request"), null);
  assert.equal(run("", "pull_request"), null);
  assert.equal(run(""), null);
  assert.equal(run("HEAD^"), null);
  assert.equal(run(base), "upgrades=false");
  const shared = commit("server/src/common/date.ts", "export {};");
  commit("server/src/README.md", "notes");
  assert.equal(run(shared), "upgrades=false");
  assert.equal(run(docs), "upgrades=true");
  const docsOnly = git("rev-parse", "HEAD");
  commit("server/src/ai/unrelated.ts", "export {};");
  assert.equal(run(docsOnly), "upgrades=false");
  const before = git("rev-parse", "HEAD");
  const config = commit("server/tsconfig.build.json", "{}");
  assert.equal(run(before), "upgrades=true");
  const course = commit("server/src/commerce-courses/lesson.ts", "export {};");
  assert.equal(run(config), "upgrades=true");
  const next = commit("server/prisma/migrations/002/migration.sql", "SELECT 2;");
  assert.equal(run(course, "pull_request"), "upgrades=true");
  git("mv", sql, sql + ".old");
  commit("docs/guide.md", "rename");
  assert.equal(run(next, "pull_request"), null);
  assert.equal(run(next, "push", "refs/heads/dev"), null);
  assert.equal(run(next), "upgrades=true");
});

test("the workflow compares the full initial push, later pushes, dev and PRs to their correct bases", (t) => {
  const client = job("client");
  assert.match(client, /fetch-depth: 0/);
  assert.ok(client.includes("PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}"));
  assert.ok(client.includes("PUSH_BEFORE_SHA: ${{ github.event.before }}"));
  assert.ok(client.includes("I18N_BASE: ${{ steps.i18n_base.outputs.sha }}"));
  assert.ok(client.includes('run: npm run audit:i18n -- --base "$I18N_BASE"'));
  const step = client.split("id: i18n_base")[1].split("\n      - name:")[0];
  const script = step.split("run: |\n")[1].replace(/^ {10}/gm, "");
  assert.ok(!script.includes("${{"), "event values must be passed through the environment");

  const { cwd, git, commit } = gitFixture(t);
  const root = commit("config", "original");
  git("switch", "--quiet", "-c", "candidate");
  const earlier = commit("Page.tsx", "export const Page = () => <p>New hardcoded copy</p>;");
  commit("unrelated", "later change");
  git("switch", "--quiet", "dev");
  const dev = commit("other", "dev advanced");
  git("update-ref", "refs/remotes/origin/dev", dev);
  git("switch", "--quiet", "candidate");

  const output = join(cwd, "step-output");
  const resolve = (event, before, prBase = "") => {
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-c", script], {
      cwd, encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output,
        PUSH_BEFORE_SHA: before, PR_BASE_SHA: prBase },
    });
    const text = readFileSync(output, "utf8").trim();
    if (result.status !== 0) {
      assert.equal(text, "");
      return null;
    }
    assert.match(text, /^sha=[0-9a-f]{40}$/);
    return text.slice(4);
  };
  const zero = "0".repeat(40);
  const initial = resolve("push", zero);
  assert.equal(initial, root);
  assert.match(git("diff", initial, "HEAD"), /New hardcoded copy/);
  assert.doesNotMatch(git("diff", "HEAD^", "HEAD"), /New hardcoded copy/);
  assert.equal(resolve("push", earlier), earlier);
  assert.equal(resolve("pull_request", zero, dev), dev);
  assert.equal(resolve("push", "f".repeat(40)), null);
  assert.equal(resolve("push", "HEAD^"), null);
  assert.equal(resolve("pull_request", earlier, ""), null);
  git("update-ref", "refs/remotes/origin/dev", "HEAD");
  assert.equal(resolve("push", zero), null);
  git("update-ref", "-d", "refs/remotes/origin/dev");
  assert.equal(resolve("push", zero), null);
  git("switch", "--quiet", "dev");
  assert.equal(resolve("push", root), root);
});
