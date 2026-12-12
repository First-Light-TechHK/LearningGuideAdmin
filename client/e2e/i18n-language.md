# BackOffice language checks

Run in `client` with Node 22.12 or newer. The normal client CI job installs Chromium,
runs this suite after the course layout tests and uploads the JSON as `admin-browser`.

```sh
npm ci
npx --no-install playwright install chromium
I18N_BROWSER_REPORT="$PWD/admin-browser.json" npm run test:e2e:i18n
```

The test starts a loopback Vite server and Chromium. All API responses are intercepted
fixtures. It never connects to a deployed environment. Use the separate
[production integration](../../scripts/production-integration/README.md) for actual
Nest, Next, PostgreSQL, access control and two-tab saves.

## Keeping the matrix current

- `i18n-evidence.mjs` loads each configured `LOCALES` JSON file directly. It never uses
  the app's translator or fallback. The test checks visible text, ARIA labels, titles,
  placeholders and fixture values, including chart keyboard navigation, dates,
  percentages, missing data, zero, errors, empty lists and retry.
- The route list comes from literal `Route path` entries in `src/App.tsx`. The locale
  wrapper, pathless layouts, index redirects without a path and wildcard are excluded.
  Add an entry in `i18n-language.e2e.test.mjs` for each new route. Provide a concrete
  path for dynamic parameters and at least one unique, visible control on that page.
  The final test fails on any missing language × route pair.
- Each check supplies a selector and a catalogue key. Dynamic values use explicit
  fixture variables. `legacy.*` marks expectations for inline UI strings outside the
  catalogue. Keep those expectations independent of the page implementation.
  `fixture.*` denotes a known data value. Negative controls mutate a real sign-in
  heading to the wrong string in the same language and then to an unresolved variable.
- Rows list the language, route template, state, counts, status and successful
  control locations / keys. Their `expected` and `actual` text appears only after a
  fixed-value match. Input values and email examples are redacted. Raw DOM and API
  payloads are never exported. A missing scenario is `blocked`,
  an unexpected redirect is `failed`. Only the settings index has an expected
  `redirect`. Its employee-account destination is checked separately.

## Current scope

Both configured languages visit all 21 route templates. The settings index redirects
to employee accounts. The 20 pages per language include the public account forms,
course overview, editor, learner preview, Portal preview, operations, Knowledge,
AI Tutor, orders, reporting, students, HelpDesk and five settings subpages.

The Portal preview and account-link pages exercise missing-link states. The order
list is empty. Learning access, students and sandbox reset include unavailable
states. No payment, reset, notification or account change is performed. This is
page and selected-control coverage. It does not exercise every modal, permission
combination, catalogue leaf or successful token flow. Use `npm run audit:i18n`
for the separate static catalogue and source checks.
