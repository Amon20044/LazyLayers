# Contributing to lazy-layers-cache

Thank you for helping. This guide gets you from a fresh clone to a merged pull request. Read
[ARCHITECTURE.md](ARCHITECTURE.md) before changing anything under `src/cache/` or `src/memory/`.

## Set up

Node.js 20, 22 or 24. Nothing else is needed for the unit suite.

```bash
git clone https://github.com/Amon20044/LazyLayers.git
cd LazyLayers
npm ci
npm run build
npm test
```

`npm test` runs every test file. Tests that need Redis, RabbitMQ, NATS or MongoDB skip, saying why,
when the service is not available.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | Format check, lint and typecheck. Run before every push. |
| `npm run fix` | Apply formatting and safe lint fixes. |
| `npm run build` | Compile the ESM (`dist/`) and CommonJS (`dist-cjs/`) packages. |
| `npm test` | All tests against the built package. |
| `npm run test:audit` | All tests against disposable Docker Redis, RabbitMQ and NATS. |
| `npm run ci` | What CI runs on a pull request: clean, check, build, test, verify the package. |
| `node scripts/build-baseline.mjs 0.7.0` | Build a released version from its tag into `.baseline/` for paired benchmarks and the mixed-version test. |

Run the live-service suite with `npm run test:audit` (Docker) or by pointing `REDIS_URL`,
`RABBITMQ_URL` and `NATS_URL` at services you control. Never point tests or benchmarks at a
production service.

## Writing code

The goal is code a reader understands top to bottom without holding other files in their head.
Biome enforces formatting; the rest is checked in review.

- **One concept per file**, around 300 lines or fewer. Explain in the pull request if a file must be
  longer.
- **Functions do one thing.** Extract a named helper instead of commenting what the next block does.
- **Names carry units**: `ttlMs`, `maxEntryBytes`, `DEFAULT_LOCK_TTL_MS`.
- **No magic numbers.** Name every limit and default, with a comment saying why that value.
- **No `any`** in new code. Use `unknown` and narrow it, or declare the small interface you need.
- **Depend on capabilities, not classes.** Detect optional store abilities with a type guard (see
  `isInspectableStore`, `describeStore`), not `instanceof`.
- **Comments say why**: a constraint, a measurement, or a decision. Every exported symbol has a
  TSDoc summary.
- **Hot paths allocate nothing.** On the L1 hit path: no new objects, no `await`, no event object
  unless a listener exists (`hasEventListeners()`), no debug fields unless `log.debugEnabled`.
- **Bounded everything.** Every map, queue and retry list has a count limit and a byte limit.

## Tests

Every behaviour change ships with a test that fails before the change and passes after it.

- Put tests in `test/` as `*.test.js`, importing from `../dist/`.
- Prefer deterministic tests: seeded randomness (see `test/eviction-policies.test.js`), injected
  clocks, and polling for a condition instead of sleeping for a guess.
- For an eviction policy, add a reference model and compare eviction order over seeded random
  sequences, as the built-in policies do.
- If a change could affect a rolling deploy, run `test/mixed-version.test.js` with `REDIS_URL` set
  after `node scripts/build-baseline.mjs 0.7.0`.

## Performance changes

A performance claim ships with the command that measured it and the raw result.

1. Build the baseline: `node scripts/build-baseline.mjs 0.7.0`.
2. Run the same benchmark against the baseline and your build, one after the other, on an idle
   machine (see [benchmarks/results/README.md](benchmarks/results/README.md)).
3. Compare with `node scripts/audit-compare.mjs before.json after.json`.
4. Put the numbers in the pull request, including anything that got slower.

Competitor comparisons live in `benchmarks/competitors/` with pinned versions. Install them with
`npm ci` in that directory.

## Adding a store, event bus, codec or eviction policy

- **Store:** implement `CacheStore` (`get`, `set`, `getOrSet`, `has`, `delete`, `deleteByPattern`,
  `clear`, `size`). Optional capabilities: `EncodedCacheStore` (skip re-encoding), `InspectableStore`
  (dashboard key explorer), `DescribableStore` (dashboard label), `AtomicPublishStore`
  (lease-checked writes). Put a new backend's client library in `peerDependencies` and load it with
  `importPeer()` so the root import stays light.
- **Event bus:** implement `EventBus`. Report `onStatus`, so the cache stops trusting L1 during a
  gap and reconciles afterwards.
- **Eviction policy:** implement `EvictionPolicy` (see `src/memory/policies/types.ts`), add a
  reference-model test, and add it to `benchmarks/policies.mjs`.

## Pull requests

- One logical change per pull request.
- `npm run ci` passes.
- Update `CHANGELOG.md` under the unreleased version, and the README or docs for any behaviour or
  configuration change. Breaking changes also go in `MIGRATION.md`.
- Commit messages: an imperative subject line under 72 characters, then a body explaining why.
- Formatting-only commits go in `.git-blame-ignore-revs`.

## Documentation site

The Fumadocs source lives in `documentation/content/docs`.

```bash
npm run docs:dev
npm run docs:build
```

See [documentation/README.md](documentation/README.md) for content validation.

## Reporting security issues

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
