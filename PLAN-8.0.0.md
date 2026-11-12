# lazy-layers-cache 8.0.0 — implementation plan

Status: proposed. Baseline: 0.7.0 (published to npm, source uncommitted in the working tree).

This document is written for the person implementing 8.0.0. It states what to build, in what order, why,
and how to tell when each part is done. Read sections 1–4 before touching code. Sections 5–13 are the
work, in order. Section 14 is the checklist that gates the release.

Version note: the release is numbered **8.0.0**, a major version, as requested. The breaking changes
(optional peer dependencies, dashboard credentials, debug logging) justify a major bump either way.

---

---

## 0. Status (updated during implementation)

This section records what has been built, what was measured, and where the implementation departed
from the plan below. Everything is on the `to-8.0.0` branch; nothing is pushed or published.

### Done

| Plan section | Delivered |
|---|---|
| Phase 0 | 0.7.0 committed and tagged (`v0.7.0`, `v0.6.3`); baseline results in `benchmarks/results/0.7.0/`; `scripts/build-baseline.mjs`; `test/mixed-version.test.js` (0.7.0 ⇄ working tree over one Redis and bus, both directions). |
| Phase 1 | Biome (format + lint), `npm run check` / `npm run fix`, formatting commit in `.git-blame-ignore-revs`, lint errors fixed, `.editorconfig`, `CONTRIBUTING.md`, `ARCHITECTURE.md`, `CODE_OF_CONDUCT.md`, issue and PR templates, CI runs `check`, the mixed-version test and the quick policy matrix. |
| §7 L1 engine | Slot table, `EvictionPolicy` contract, LRU / SIEVE (with `maxVisits`) / FIFO, registry, reference-model tests (SIEVE matches the paper's pseudocode), policy matrix with Bélády optimum. `lru-cache` removed from runtime dependencies. |
| §7.5 gate | Run with S3-FIFO added. SIEVE wins every skewed workload (up to 13.6 points) but loses up to 9.9 points on abrupt hot-set shifts. S3-FIFO has the lowest mean miss ratio (56.4% against LRU's 61.3%) and a worst case of +4.5 points, so **S3-FIFO is the default**. Confirmed through `MemoryStore` with admission on: 56.7% against `lru+admission`'s 60.5%, worst case +4.5. Recorded in `benchmarks/results/8.0.0-dev/policies.md` and `policies-store.md`. |
| §8 hot path | Synchronous L1 hit, no copies, trusted bytes skip validation, events only with listeners, cached 1 ms clock, per-slot admission hash, reference value mode, `peekLocal`, leader registered before the first await (stampede shares the L2 read), followers share the leader promise, fail-safe snapshots taken on L1 expiry/eviction. |
| §9 extensions | Optional peers for ioredis, amqplib, NATS, lz4-napi, snappy (`importPeer`, `MissingPeerDependencyError`), `registerNativeCodecs`, `nativeCodecsReady`, `describe()` capability, per-cache `logger`, conformance kits at `lazy-layers-cache/testing`. |
| §10 wave 1 | `getMany` / `setMany` / `deleteMany` / `getOrSetMany`, `namespace()`, `staleWhileRevalidate`, `ttlJitter`, `ms()`. |
| §11 observability | Loader latency histogram, stale-by-reason, L1 / budget / in-flight gauges, `l1_info`, `/api/gauges`, Engine panel, layer labels from `describe()`, no default credentials, alias route removed. |
| §13 benchmarks | `benchmarks/policies.mjs`, `benchmarks/competitors/` (pinned versions, fresh process per run, interleaved rounds, load average recorded). |
| Release docs | `CHANGELOG.md` (8.0.0 unreleased), `MIGRATION.md`, README, docs site pages for eviction and batching, corrected docs. |
| §8.4 write path | One-copy encode (msgpackr `RESERVE_START_SPACE`, internal `encodeWithStats`), read-once `CACHE_FORMAT`, bounded size estimate for reference mode (`sizeOf: 'estimate' \| 'encoded' \| fn`), sweep skipped until the earliest possible expiry. |
| §6 Phase 2 (partial) | `FailSafeStore`, `NegativeCache`, `TagTokens`, `LeaseWaiters` and L1 inspection extracted into their own modules. |
| §8.6 lock waits | Waiters wake on the owner's `set` broadcast or a lease announcement (`del` with `leases`), sent only when Redis saw a waiter; polling reconciles every `reconcileMs`; each poll is one read-and-acquire round trip. |
| Optimization round | Measured A/B against the previous commit: read-through −55% (Zipf) / −58% (miss), inserts −35%, memory per entry −21% / −12%. Timer-free loader timeouts (`loadTimeout.ts`), three async frames per miss, synchronous L1 writes, hashed key revisions (`keyRevisions.ts`), O(1) ghost queue (`ghostQueue.ts`) and fail-safe eviction ring, `MemoryStore.setSync`. Competitor sources and notes in `research/competitors/`. |
| §8.8 small encoded values | Done differently from the planned slab: records of up to 2 KiB are one-byte strings (16-byte header, no ArrayBuffer), decoded through a shared scratch buffer. 276 → 76 bytes per entry (LRU), inserts −37%, reads unchanged. No allocator and no fragmentation, and records stay immutable, so snapshots can still share them. |
| Limits removed | The cache's TTL reaches L2 (it did not); `earlyRefresh` uses the TTL actually written; `maxProcessMemory` defaults to effective memory and writes check RSS; reference-mode sizes from a V8 layout model checked against measured heap; tags requested must be stored, `tagCheckMs` without a bus, last-known tokens during an L2 outage, bounded token map. |
| §9.5 conformance | `lazy-layers-cache/testing`: store, event bus and policy kits; every built-in adapter passes them. |

### Measured (Apple M5, Node 24.21, same machine as the 0.7.0 baseline)

| | 0.7.0 | 8.0.0 |
|---|---:|---:|
| Warm L1 `get()`, fail-safe on | 4,372 ns | 1,141 ns encoded, 120 ns reference |
| Paired micro benchmark: warm read / with fail-safe / promotion | — | −53% / −64% / −11% |
| 10,000 callers on one cold key (20 ms loader) | 66 ms | 31 ms |
| Runtime dependencies | 8 | 1 |

### Departures from the plan, and why

- **Durations:** `ms('2.5h')` instead of accepting strings in every `*Ms` option. Keeps option types
  numeric and parsing off request paths.
- **Fail-safe retention:** implemented as a removal hook from the built-in L1 instead of a logical
  vs physical expiry inside each entry. Same effect (no per-hit work, no second copy), smaller
  change. Snapshot lifetime now runs from expiry, matching the option's documentation.
- **Overwrite in SIEVE:** a replaced key is re-inserted and marked visited (it keeps its popularity)
  rather than keeping its queue position.
- **Metric prefix:** kept `lazycache` to avoid breaking existing dashboards.
- **Tests:** stay JavaScript against `dist/`; services are already optional (tests skip with a
  reason), so a contributor needs only Node.
- **hybridCache.ts split (Phase 2):** partial. Fail-safe and negative-cache storage are extracted;
  the read path, load path, writes and invalidation still share one ~2,900-line class. Splitting
  them remains the most valuable refactor.
- **Fail-safe and byte pressure:** evictions made to free bytes report `reclaimed` and keep no
  snapshot. Without this, a full byte budget turned each eviction into a snapshot of almost the
  same size and writes were rejected (found by review, now covered by a test).
- **Reference-mode sizing:** defaults to a model of V8's object layout rather than the encoded size;
  encoding a value to measure it cost more than the rest of a write. The model is checked against
  measured heap use in `test/size-estimate.test.js`.

### Remaining

- Finish splitting `src/cache/hybridCache.ts` (§6 Phase 2) and resolve per-call options once (`ResolvedOptions`).
- Off-loop compression for large values (§8.4).
- Wave 2 and 3 features (§10): adaptive TTL, L2 read
  auto-batching, OpenTelemetry package, more stores, Redis Cluster certification, sizing advice.
- Multi-instance benchmark scenarios and the deterministic simulation harness (§13.3).
- Rebuild the dashboard as a source app (§11.2); today it is improved in place.
- Rerun the competitor benchmarks on an idle machine before quoting them publicly.
- Push the branch and the `v0.7.0` / `v0.6.3` tags (CI's mixed-version step needs `v0.7.0`).

---

## 1. What 8.0.0 is

One sentence: **the release where the cache core becomes small, fast, pluggable and easy to contribute
to, with SIEVE as a first-class L1 eviction policy and benchmarks anyone can reproduce.**

Five outcomes, in the order they are built. Nothing is cut to save time. An item leaves 8.0.0 only
when its own tests or measurements show it is not ready or does not help, and that evidence is kept.

1. **The fastest path everywhere.** A warm L1 hit does a map lookup, an expiry check and one byte
   write. Today it does two buffer copies, a validation pass, a MessagePack decode, two auxiliary map
   mutations, a guard allocation and a memory budget reservation (section 2). The same treatment is
   applied to writes, loads, Redis round trips, the bus, memory and start-up (section 8).
2. **A pluggable L1 engine.** Eviction policy, admission policy, codec, store, event bus, clock, logger
   and metrics sink are all contracts with registries. SIEVE and LRU ship built in.
3. **A light install.** `npm install lazy-layers-cache` pulls one runtime dependency. Redis, NATS,
   RabbitMQ and the native codecs become optional peers behind subpath imports.
4. **A codebase a stranger can contribute to.** Formatter, linter, fast offline tests, small files,
   conformance kits for adapters, issue and PR templates, an architecture map.
5. **Evidence that sells.** A benchmark suite against named competitors with pinned versions, raw data
   in the repository, and the losing cases published next to the winning ones.

### Non-goals for 8.0.0

- No rewrite in another language, no worker-thread L1, no separate routing service.
- No general plugin or middleware system. Contracts and events are the extension points.
- No new work on `transactions` or `coordination` beyond moving files. The cache is the product.
- No change to the HC1 wire format or the invalidation event wire format. A 0.7 instance and a 0.8
  instance must share one Redis and one bus during a rolling deploy.

---

## 2. Where the code is today (measured facts)

These are the facts the plan is built on. Re-verify any of them before relying on it.

| Area | Fact | Source |
|---|---|---|
| Size | 15,712 lines in `src/`. `hybridCache.ts` is 2,121, `dashboard.ts` 1,577, `redisStore.ts` 1,111. | `wc -l` |
| L1 engine | `lru-cache` with a count-valued `maxSize`, plus a 4,096-byte decayed counter array for admission. | `src/cache/memoryStore.ts` |
| L1 values | Stored as HC1-encoded buffers. Every hit decodes. | `memoryStore.ts:120-134` |
| Hit path cost | `get` → `observeKey` (map set, object alloc, `tryReserve`) → `getEncoded` (`Buffer.from` copy) → `decodeCacheRecord` → `rememberStale` (`allocUnsafeSlow` + copy on every hit) → `emit` → `releaseKey` (map delete). | `hybridCache.ts:537-578, 1404-1434, 1733-1755` |
| Hit speed | Warm L1 read: 36.2 ms per 20,000 ops (about 1.8 µs per op), 30% slower than 0.6.2. The performance gate already flags it. | `audit/03-complexity-report.md` |
| Options | `options.x ?? this.options.x ?? DEFAULT` is re-resolved on each call. | throughout `hybridCache.ts` |
| Coupling | Four `instanceof MemoryStore` checks in the orchestrator. Root `index.ts` statically imports ioredis, amqplib, NATS, lz4-napi, snappy. | `hybridCache.ts:384,460,1578,1769`, `src/index.ts` |
| Dependencies | Eight hard runtime dependencies, two of them native. | `package.json` |
| Codecs | Closed `Record<CodecName, Codec>`. Native modules imported at module top. | `src/utils/codecs.ts` |
| Env access | Core reads `CACHE_FORMAT`, `CACHE_COMPRESSION`, `CACHE_DEBUG_SERIALIZATION`, `LAZY_OBS_*`. | `src/utils/serializer.ts`, `src/observability/types.ts` |
| Tests | 40 files, about 10,000 lines of plain JS importing `../dist`. A build is required first. Many need live Redis, RabbitMQ and NATS. | `test/` |
| Tooling | No formatter, no linter, no coverage, no issue or PR templates. 92 source lines exceed 140 characters. `memoryBudget.ts` packs several statements per line. | repository root |
| Git | No tags. 0.7.0 is on npm but not committed. 233 tracked files (49 MB) under `audit/raw`, including heap snapshots. | `git tag`, `git ls-files` |
| Observability | Counters only. No latency histograms, no eviction or memory gauges, no cache-name label. Dashboard hardcodes "LRU", "Redis", and default credentials `lazydev` / `lazydev`. Metric prefix is `lazycache`, package is `lazy-layers`. | `src/observability/` |
| Missing features | No tag invalidation, no stale-while-revalidate or early refresh, no TTL jitter, no batch get/set, no namespaces. | grep of `src/` |

What is already strong and must be preserved: bounded resources everywhere, mutation guards and
generation tracking, invalidation trust state, atomic Redis publication, fail-safe, soft and hard
timeouts, origin load gate, decode limits, the audit culture of "no claim without raw evidence".

---

## 3. Rules for the implementer

### 3.1 Process

- Follow `AGENTS.md`: `Amon20044 <202251015@iiitvadodara.ac.in>` is the sole commit author. No co-author,
  generated-by or tool attribution in commits, pull requests, release notes or documentation.
- Work in the phases of section 5. One phase is one or more pull requests. `npm run ci` is green at the
  end of every pull request. Never mix a file move with a behaviour change in one commit.
- Publish prereleases as `8.0.0-alpha.N` and `8.0.0-beta.N` on the npm `next` dist-tag. `latest` moves
  only at the final gate.
- Every behaviour change ships with a test that fails before it and passes after it.
- Every performance claim ships with the raw result file and the command that produced it. A result that
  got worse is recorded, not hidden. This is existing project policy (`CONTRIBUTING.md`); keep it.
- When a measurement contradicts this plan, the measurement wins. Write down what changed and continue.

### 3.2 Code style (enforced by tooling where possible)

The goal is that a reader understands a file top to bottom without holding other files in their head.

- **One concept per file.** Target 300 lines or fewer. A file over 400 lines needs a stated reason.
- **One statement per line.** Line width 100. No chained statements separated by `;` on one line.
- **Functions do one thing.** Target 40 lines or fewer. Extract a named helper before adding a comment
  that says what the next block does.
- **Names carry units.** `ttlMs`, `maxEntryBytes`, `DEFAULT_LOCK_TTL_MS`. No bare `timeout` or `size`.
- **No magic numbers.** Every default is a named export in one `defaults.ts` with a comment saying why
  that value. The dashboard config view reads the same constants.
- **No `any` in `src/`.** Use `unknown` and narrow, or declare a minimal structural interface for the
  third-party client. `as unknown as` is allowed only inside an adapter file, with a one-line reason.
- **Resolve options once.** A `resolveOptions()` function validates and returns a frozen
  `ResolvedOptions` at construction. Per-call overrides merge through one `withOverrides()` helper.
  Nothing else reads raw options.
- **Depend on contracts, not classes.** The orchestrator never names a concrete store, bus or codec and
  never uses `instanceof` on one. Optional abilities are discovered through capability type guards.
- **Dependency direction.** `contracts` ← `core` ← `memory | serialization | stores | buses |
  observability` ← `setup`. Nothing in `core` imports from an adapter directory. A lint rule checks it.
- **No ambient state in core.** No `process.env`, `Date.now()`, `Math.random()`, `console` or timers in
  `core/`. They arrive as injected `Clock`, `Logger`, `IdSource` and `Scheduler`. Only `setup/env.ts`
  reads the environment.
- **Errors are typed.** Each error class has a stable string `code`. Errors that the caller is expected
  to handle are documented on the method that throws them.
- **Comments say why.** Every exported symbol has a TSDoc summary. Internal comments explain a
  constraint or a non-obvious decision, never restate the code.
- **Hot-path discipline.** On the L1 hit path: no allocation, no `await` across a synchronous store, no
  event object unless a listener exists, no clock read unless an entry has a TTL.

How the principles map: single responsibility is the file and function rule; open/closed is the registry
rule (new policy, codec or store without editing core); Liskov is the conformance kit (every adapter
passes the same suite); interface segregation is small capability interfaces instead of one wide store
interface; dependency inversion is the direction rule. DRY is `resolveOptions` and one `defaults.ts`.
KISS is the non-goals list.

---

## 4. Decisions already made (do not re-open without new evidence)

| Decision | Choice | Reason |
|---|---|---|
| Package shape | One package, subpath exports, optional peer dependencies. | A monorepo multiplies release work for a solo maintainer. Subpaths give the same install weight. |
| Runtime dependency | `msgpackr` only. | It defines the wire format. Everything else is an adapter. |
| L1 engine | Own typed-array slot table. Remove `lru-cache`. | Needed for pluggable policies and zero allocation per entry. |
| Default policy | Decided by the gate in section 7.5, not by preference. | SIEVE loses on scan-heavy and non-skewed workloads. |
| L1 value mode default | `encoded` (unchanged). `reference` is opt-in. | Changing isolation semantics silently is a correctness risk for existing users. |
| Formatter and linter | Biome. | One dev dependency, fast, formats and lints. |
| Test runner | `node:test` through `tsx`, importing `src/`. | Already in use; removes the build-before-test step. |
| Dashboard | Rebuilt as a small source app compiled into one embedded asset. | A 1,577-line string template cannot be reviewed or extended. |
| Wire formats | HC1 and event wire unchanged. | Rolling deploys across 0.7 and 8.0. |
| Native or WebAssembly core | No. Optional off-heap store may be explored after 8.0.0. | Boundary cost exceeds the JS lookup; Workers cannot load native code (8.11). |
| Primary comparison | Bentocache. | Closest feature set (section 17). |

---

## 5. Phase map

| Phase | Name | Depends on | Ships as |
|---|---|---|---|
| 0 | Baseline and safety net | — | commit + tag |
| 1 | Contributor foundation | 0 | alpha.1 |
| 2 | Structural refactor, no behaviour change | 1 | alpha.2 |
| 3 | L1 engine: slot table, policies, SIEVE | 2 | alpha.3 |
| 4 | Performance engineering (every path) | 3 | alpha.4 |
| 5 | Extension model and light install | 2 | beta.1 |
| 6 | Features for scale | 4, 5 | beta.2 |
| 7 | Observability and dashboard | 5 | beta.3 |
| 8 | Benchmarks, docs, site | 4, 6, 7 | rc.1 |
| 9 | Release | all | 8.0.0 |

Phases 3–4 and 5 can proceed in parallel after phase 2.

---

## 6. Phase 0–2: make the ground solid

### Phase 0 — Baseline

1. Commit the 0.7.0 working tree as it was published. Tag `v0.7.0`. Back-tag earlier releases from the
   changelog where the commit is identifiable.
2. Freeze a performance baseline: run the existing `bench:audit`, `bench:herd`, `bench:release-memory`
   and `benchmarks/audit-policies.mjs` on the 0.7.0 build. Save results under
   `benchmarks/results/0.7.0/` with the environment manifest. Every later comparison uses these files.
3. Add a **mixed-version test**: one 0.7.0 instance (installed from npm into a fixture) and one working
   tree instance share Redis and a bus; writes, invalidations and peer priming flow both ways. It stays
   in the integration suite until 9.0.

Done when: tags exist, baseline files are committed, the mixed-version test passes on the 0.7.0 tree.

### Phase 1 — Contributor foundation

No runtime behaviour changes in this phase.

Tooling
- Biome with line width 100, plus `.editorconfig`. Apply the formatter in one isolated commit and list
  that commit in `.git-blame-ignore-revs`.
- `npm run check` = format check + lint + typecheck. `npm run fix` applies fixes.
- Tighten `tsconfig`: `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`,
  `verbatimModuleSyntax`. Fix what they find; do not suppress.

Tests
- Convert tests to TypeScript importing from `src/`, run with `node --test --import tsx`.
- Three directories: `test/unit` (no network, no Docker, whole suite under 30 seconds),
  `test/integration` (live services through the existing disposable Docker runner), `test/conformance`.
- `npm test` runs unit only. `npm run test:integration` runs the rest. A contributor with only Node
  installed must be able to run `npm test`.
- Rename tests and CI steps that are named after versions or audits (`release-safety-regressions`,
  "Run v0.5.2 …") to names that describe behaviour.
- Coverage through `node --test --experimental-test-coverage`, reported in CI. Set the threshold at the
  measured value after conversion and ratchet upward; do not pick a number first.
- Add `fast-check` for property tests (used heavily in phase 3).

CI
- Split into `check` (format, lint, types), `unit` (Node 20, 22, 24; Linux, macOS, Windows),
  `integration` (Linux with services), `package` (`publint`, `@arethetypeswrong/cli`, `size-limit` on
  the root entry, ESM and CJS smoke), `docs`, `site`. Keep `performance.yml`.
- Add a Workers-runtime job and a Bun and Deno smoke job for the entries that claim to be portable.

Repository hygiene
- Move `audit/raw` out of the main tree: keep the written reports, publish the raw receipts as release
  assets or CI artifacts, and link them. Keep one small sample for the reproduction guide.
- Decide the fate of root `index.html` (112 KB), `LazyLayers.webp` and `public/`: move under `site/` if
  the site build uses them, delete otherwise.
- Update `SECURITY.md` (the supported-versions table still says 0.6.x).

Contributor documents
- `ARCHITECTURE.md`: module map, dependency direction, the read path and the load path as two diagrams,
  the list of invariants (section 12), where to add a store, bus, codec or policy.
- `CONTRIBUTING.md`: setup in three commands, how to run each test tier, the style rules of section 3.2,
  commit message format, how to add a changelog entry, how a pull request is reviewed.
- `CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/` (bug, feature, adapter request, benchmark dispute),
  `PULL_REQUEST_TEMPLATE.md`, `CODEOWNERS`, labels including `good first issue` and `help wanted`.
- `ROADMAP.md`: public, short, derived from this plan.
- Open GitHub Discussions; route design proposals there with a one-page RFC template.

Done when: a fresh clone passes `npm ci && npm run check && npm test` with no services running.

### Phase 2 — Structural refactor (behaviour preserving)

Target layout. Move files first, then split, then rename; each as its own commit.

```
src/
  contracts/        interfaces only: CacheStore + capabilities, EventBus, Codec, EvictionPolicy,
                    AdmissionPolicy, DistributedLock, MetricsSink, Logger, Clock, Scheduler
  core/
    cache.ts            public class; thin orchestrator that delegates to the paths below
    readPath.ts         get, L1 hit, L2 read and promotion
    loadPath.ts         getOrSet: singleflight, origin gate, distributed lock, timeouts
    writePath.ts        set, delete, pattern and tag invalidation
    singleflight.ts     in-flight map, follower limits
    failSafe.ts         stale retention
    negativeCache.ts
    invalidation/       generations.ts, eventDedupe.ts, trustState.ts, remoteEvents.ts
    options.ts          resolveOptions, withOverrides, validation
    defaults.ts  errors.ts  events.ts
  memory/           slotTable.ts, memoryStore.ts, memoryBudget.ts, memorySignals.ts,
                    policies/, admission/
  serialization/    hc1.ts, codecRegistry.ts, limits.ts, validation.ts, codecs/
  stores/           redis/, cloudflare-kv/, durable-object/
  buses/            redis/, rabbitmq/, nats/, broadcast/, mongo/
  observability/    metrics/, exporters/, http/, dashboard/
  setup/            setupCache.ts, env.ts
  testing/          conformance kits (public subpath)
  coordination/  transactions/  cloudflare/   moved as-is
```

Steps
1. Write characterization tests for anything in `hybridCache.ts` that lacks one, before moving it.
2. Introduce `ResolvedOptions`. Replace every per-call `??` chain.
3. Extract each concern from `hybridCache.ts` into the files above. Each extracted unit owns its map,
   its byte accounting and its limits, and exposes a small interface. The orchestrator keeps no maps.
4. Replace the four `instanceof MemoryStore` checks with capabilities:
   `StatsCapable`, `Closable`, `SyncCommitStore` (a store whose `set` commits before yielding),
   `SyncReadable` (phase 4).
5. Remove `any` from `src/`. Reformat `memoryBudget.ts` and `memoryStore.ts` to one statement per line.
6. Collapse the three class names. `LayeredCache` is the class; `HybridCache`, `LazyLayersCache` and
   `ManagedLazyLayersCache` remain as deprecated aliases for one minor.

Gate: the full 0.7.0 test suite passes unchanged in meaning. `bench:audit` shows no scenario worse than
baseline beyond the existing tolerance (max of 10% or 3 × baseline relative MAD).

---

## 7. Phase 3: the L1 engine and SIEVE

### 7.1 What SIEVE is, and what it is not, in Node

SIEVE keeps entries in insertion order with one `visited` bit each and one moving pointer, the hand.

- **Hit:** set `visited = 1`. Nothing moves.
- **Insert:** link the new entry at the head with `visited = 0`.
- **Evict:** start at the hand (or the tail if the hand is unset). While the entry under the hand is
  visited, clear the bit and step toward the head, wrapping to the tail. Evict the first unvisited
  entry. Leave the hand on its neighbour toward the head.

Why it suits this library: a hit is one byte write instead of the six pointer writes LRU needs, new
unpopular entries leave quickly, popular entries are retained without being moved, and the whole policy
is about 60 lines.

What must not be claimed: the source article's large gains in BIND 9 come mostly from removing list
locking on hits in a multi-threaded server. Node runs the cache on one thread, so that benefit does not
transfer. The gains to expect here are a cheaper hit, a better miss ratio on skewed (web-like) key
popularity, and simpler code. SIEVE is weaker than LRU when a sequential scan is interleaved with
popular keys and on workloads without popularity skew. The benchmark matrix in 7.5 decides the default.

### 7.2 Slot table

One structure owns entry storage for every policy. Slot 0 is reserved as "none" so links fit in
unsigned arrays.

```
index      Map<K, slot>
keys       K[]                    values   V[] or Buffer[]
expiresAt  Float64Array           (0 = no expiry; monotonic clock)
bytes      Uint32Array            accounted size of the entry
free list  Uint32Array stack
```

- Arrays grow by doubling up to `maxEntries`; an empty store allocates almost nothing. This preserves
  the 0.6.3 result for empty-store memory.
- No object is allocated per entry.
- The table exposes `insert`, `lookup`, `remove`, `slotOf`; it knows nothing about ordering.

### 7.3 Policy contract

```ts
export interface EvictionPolicy {
  readonly name: string;
  onInsert(slot: number): void;
  onHit(slot: number): void;
  onRemove(slot: number): void;
  /** Slot to evict next, or 0 when empty. `isExpired` lets the policy prefer dead entries. */
  selectVictim(isExpired: (slot: number) => boolean): number;
  resize(capacity: number): void;
  clear(): void;
  /** Counters for metrics, for example hand steps per eviction. */
  stats(): Readonly<Record<string, number>>;
}
export type EvictionPolicyFactory = (capacity: number) => EvictionPolicy;
```

A policy holds only integer metadata in typed arrays indexed by slot. It never sees keys or values,
which makes every policy a pure, deterministic unit to test.

Built in:
- `lru` — doubly linked list in two `Uint32Array`s. Replaces `lru-cache`.
- `sieve` — `prev`, `next`, a `Uint8Array` of visit counts, `head`, `tail`, `hand`. Option `k`
  (default 1) caps the count: a hit increments up to `k`, a hand pass decrements. `k = 1` is canonical
  SIEVE; larger `k` trades some simplicity for scan tolerance.
- `fifo` — control for benchmarks.

Selected by `levels.L1.policy: 'sieve' | 'lru' | 'fifo' | EvictionPolicyFactory`. Third parties register
names through `registerEvictionPolicy(name, factory)`.

SIEVE details that are easy to get wrong:
- `onRemove(slot)` when `slot === hand` must move the hand to the neighbour toward the head first.
- An expired entry under the hand is evicted regardless of its visit count.
- The eviction loop is amortized O(1) but one call can walk the whole list when every entry is
  visited. Do not cap the walk (a cap breaks the algorithm). Record steps per eviction as a histogram
  and report the worst case in the benchmark results.
- Replacing an existing key keeps its position and its visit count; it is not a new insertion.

### 7.4 Admission, expiry and bytes

- **Admission** becomes its own contract, `AdmissionPolicy { record(keyHash); admit(candidateHash,
  candidateBytes, victimSlot) }`, with `none` and `frequency` (the existing decayed counter array,
  moved, not rewritten). The policy supplies the victim the candidate is compared against. Call the
  existing sketch what it is; it is not TinyLFU.
- **Expiry** has three mechanisms and no per-entry timers: (1) a read of an expired entry removes it
  and reports a miss; (2) the eviction hand prefers expired entries; (3) a bounded sweep visits at most
  16 slots per write so expired entries release bytes without memory pressure. `size()` and `stats()`
  stay exact by finishing the sweep.
- **Bytes** keep the current rules: reserve from the shared `MemoryBudget`, evict at most 16 entries per
  write, reject before allocating, reject under pressure.

### 7.5 Correctness and the default-policy gate

Tests
- Model-based property tests (`fast-check`): random operation sequences against a slow, obviously
  correct reference implementation of each policy. Compare the exact eviction order.
- Differential test for `lru` against `lru-cache` as an oracle on random traces (dev dependency only).
- Reference check for `sieve`: replay a public trace and compare the miss count with the published
  reference implementation of SIEVE at the same capacity. The counts must match exactly.
- Invariants after every operation: list length equals index size, no slot both free and linked,
  accounted bytes equal the sum of entry bytes, hand is 0 or a linked slot.

Policy matrix (extend `benchmarks/audit-policies.mjs`)
- Policies: `lru`, `sieve` (k = 1), `sieve` (k = 3), `fifo`; each with admission on and off.
- Workloads: Zipf at α 0.6, 0.8, 1.0, 1.2; uniform; pure scan; scan interleaved with a hot set; loop;
  shifting hot set; burst; mixed value sizes; write heavy. Plus at least two public production traces.
- Capacities: 0.1%, 1%, 5%, 10%, 25% of distinct keys.
- Report: object miss ratio, byte miss ratio, CPU per million requests, bytes of metadata per entry,
  p99 operation time, worst eviction walk. Include the offline optimal (Bélády) as the ceiling.

Default rule: `sieve` becomes the default only if, across the matrix, its miss ratio is at least as good
as `lru` on the skewed and trace workloads, its CPU per request is lower, and no workload regresses by
more than an agreed bound (propose 5 percentage points of miss ratio) without a documented mitigation
(`k`, or choosing `lru`). Otherwise `lru` stays the default and `sieve` is one line of configuration.
Publish the full matrix either way, with a "which policy for which workload" table in the docs.

---

## 8. Phase 4: performance engineering

The goal is the fastest result on every path a request can take, not only the L1 hit. Nothing here is
skipped to save time. An item is dropped only when its own measurement shows it does not help, and that
measurement is kept.

### 8.1 Method: how every optimisation is done

1. **Isolate.** Write or pick a benchmark that exercises only the cost in question.
2. **Profile.** Capture a CPU profile (`--cpu-prof`), and where relevant a heap profile (`--heap-prof`),
   deoptimisation trace (`--trace-deopt`) and GC trace (`--trace-gc`). Keep the files.
3. **Change one thing.**
4. **Re-measure.** Same machine, fresh process per run, at least 10 repeats, median with MAD and a
   bootstrap interval. Use the existing comparator.
5. **Record.** One row in `benchmarks/LEDGER.md`: the change, the hypothesis, before, after, kept or
   reverted, link to raw results. Reverted experiments stay in the ledger so nobody repeats them.

Permanent guards, added once and run in CI:

- **Allocation guard.** One million warm hits with `--expose-gc`; the heap delta must stay within a
  small fixed tolerance. This catches a reintroduced per-hit object or buffer.
- **Round-trip guard.** A counting Redis client asserts the exact number of commands each operation
  sends. A change that adds a command fails the test.
- **Deoptimisation guard.** A CI job runs the hot benchmarks with `--trace-deopt` and fails on a
  deoptimisation inside the listed hot functions.
- **Regression gate.** The existing statistical gate, extended to every suite in section 13.

### 8.2 Budgets

Targets are hypotheses until measured. Record the measured number next to each.

| Path | Today (from code or audit) | Target |
|---|---|---|
| L1 hit, `reference` mode, `peekLocal` | not available | Within 1.5 × of `Map.get` plus an expiry check |
| L1 hit, `reference` mode, `get()` | not available | Cost of one resolved promise above `peekLocal` |
| L1 hit, `encoded` mode | about 1.8 µs; validates then decodes on every hit | One decode pass, no validation pass, no copies; at least 3 × faster than 0.7.0 |
| `set` to L1 | Three copies of the payload | One encode, one copy |
| Cold miss with Redis, lock enabled | Read, acquire, re-read, publish, release: five commands plus the bus publish (confirm with the counting client) | Two commands plus the bus publish |
| Contended miss in another process | Waiter polls every 50 ms | Waiter wakes within one bus hop; polling is the fallback |
| Herd of N callers on one key | 84% slower than 0.6.2 at 10,000 callers; 626 bytes of heap per waiter at 100,000 | At or below the 0.6.2 figures (106 bytes per waiter) |
| Large value compression | Synchronous on the event loop at every size | Off the event loop above a measured size threshold |
| Root import time | Loads every adapter and both native codecs | Loads core only; budget set from measurement and enforced |

### 8.3 L1 read path

1. **Synchronous L1 read.** Add the `SyncReadable` capability (`getSync`, `getEncodedSync`).
   `MemoryStore` implements it. The read path calls it without `await`.
2. **No `async` function on the hit path.** `get()` is a plain function that returns an already
   resolved promise on an L1 hit, and only enters the asynchronous path on a miss.
3. **No guard on a pure L1 hit.** A mutation guard protects work that yields. A synchronous lookup that
   returns immediately cannot race; create the guard only when the read continues to L2.
4. **No copies on a hit.** Stored buffers are immutable and owned by the store. Decode directly from the
   stored buffer. Decoded binary fields are still copied (existing ownership rule).
5. **Validate once, not on every hit.** Today each hit runs `isSafeMessagePack` (a full traversal) and
   then unpacks: two passes over the payload. Bytes this process encoded are trusted. Bytes that
   arrived from L2 or the bus are validated once, at promotion, and marked trusted in a per-slot bit.
6. **Fail-safe without a second copy.** Replace the separate `stale` map with retention inside the L1
   entry: an entry has a logical expiry and a later physical expiry. A read after logical expiry is a
   miss for normal reads and a candidate for fail-safe and stale-while-revalidate. Stale bytes are
   accounted in the same budget under the `stale` category. Remove `rememberStale` from the hit path.
7. **Events only when someone listens.** Check `handlers.size` and the diagnostics channel before
   building an event object. Metric counters are integer increments and are always on.
8. **Keys.** Compute the versioned storage key only when versioning is enabled. Normalise numeric keys
   once at the API boundary. No `String(key)` or `Buffer.byteLength` on a read.
9. **Negative cache.** Skip the lookup entirely while the negative cache is empty.
10. **Value modes.** `levels.L1.valueMode`:
    - `encoded` (default): isolation between callers, exact byte accounting.
    - `reference`: stores the object and returns the same reference with no decode. Size comes from a
      configurable estimator (default: encoded length measured once at write). Callers must not mutate
      returned values; in development mode values are deep-frozen to surface mistakes.
    Benchmarks always label which mode a row used.
11. **Synchronous local read for callers.** `cache.peekLocal(key)` returns an L1 value or `undefined`
    without a promise, never touches L2, and respects the trust state and negative cache.
12. **Clock.** Read the monotonic clock at most once per operation and not at all for entries without a
    TTL. Try a coarse cached clock (updated by a 1 ms unref'd timer); keep it only if it measures better.

### 8.4 Write path

1. **One-copy encode.** Today a write copies the payload three times: `Buffer.from(pack(value))`,
   `Buffer.concat([prefix, body])`, and the copy into the store's owned buffer. Pack into a reusable
   scratch buffer with four bytes reserved at the front for the HC1 tag, then make the single copy into
   the exact-size owned buffer. Check msgpackr's current options for reserving start space and reusing
   the output buffer before designing this; do not assume the API from memory.
2. **Encode once for both layers** when their codec policies match (exists; keep and test).
3. **Lean result on the hot path.** `serializeWithStats` allocates a six-field result per write. The
   write path uses a variant that returns only what it needs; the stats variant stays for inspection.
4. **Skip hopeless compression.** Keep a small, bounded, decaying record of recent compression savings
   per key family (the prefix before the last separator). When a family has not met the savings
   threshold recently, skip the trial and re-probe occasionally.
5. **Keep large compression off the event loop.** Above a threshold found by measurement (start the
   search at 256 KiB) use the asynchronous zlib and zstd calls, which run on the libuv pool. Below it,
   synchronous compression is faster overall. Report the effect on the p99 of unrelated requests, which
   is where blocking shows up.

### 8.5 Loader path and singleflight

1. **Followers share the leader's promise** when they have no deadline or abort signal of their own.
   Accounting for such followers is a counter, not an object per follower. A follower with its own
   deadline gets a wrapper, as today.
2. **Soft timeout keeps the load running.** Today a soft timeout aborts the loader. Change it to return
   the stale value and let the loader finish in the background, then store the result, so the next read
   is fresh. The hard timeout still aborts.
3. **Create per-load objects lazily.** Timers, abort listeners and lease objects are created only when
   the corresponding feature is active for that call.

### 8.6 Redis L2

1. **Count first.** Add the counting client and publish a table of commands per operation for 0.7.0.
2. **Read-or-acquire script.** One script returns the value, or acquires the lease, or reports
   contention with the remaining lease time. It replaces read, acquire and re-read.
3. **Publish-and-release script.** Extend the existing ownership-checked publication to release the
   lease in the same call.
4. **Wake waiters by notification.** A process waiting on another's load subscribes to the result (the
   existing bus `set` event, or a per-key notification) and reads as soon as it arrives. Polling
   remains as the fallback, with exponential backoff and jitter starting near 5 ms.
5. **Batch reads.** `getMany` maps to one `MGET` or one pipelined script. Optional auto-batching sends
   reads issued in the same tick as one call.
6. **Value and remaining TTL in one reply** on every path where scripts are available.
7. **Buffers end to end.** No string conversion of payloads in either direction.
8. **Spike: server-assisted invalidation.** Redis can notify a client when a key it has read changes
   (client-side caching with tracking). Evaluate it as an invalidation source that needs no separate
   bus. It depends on client library support, which must be checked first. Adopt only if the spike
   shows equal correctness under the fault matrix and lower propagation latency.

Every script change runs the existing lease and publication fault tests and the mixed-version test.

### 8.7 Event bus

1. **Coalesce deletes.** The delete event already carries a `keys` array. Collect deletes issued in the
   same tick into one event up to the existing key and byte limits. This needs no wire change.
2. **Invalidate groups by version, not by fan-out.** Namespace and tag invalidation bump one version
   and publish one small event, instead of enumerating keys.
3. **Bound and measure propagation.** Record publish-to-apply latency per event as a histogram.

### 8.8 Memory and garbage collection

1. **Slot table** (phase 3) removes the object per entry.
2. **Measure overhead per entry** in bytes, at 100 thousand and 1 million entries, for each value mode,
   and publish it beside the competitors' figures.
3. **Slab storage experiment for small encoded values.** One `Buffer` per entry carries fixed overhead
   and gives the collector a million objects to track. Test size-class slabs: large shared buffers
   divided into fixed-size cells, with an entry holding a slab number, offset and length. Keep one
   buffer per entry for large values. Adopt only if resident memory per million small entries drops
   and p99 does not get worse.
4. **O(1) clear.** `clear()` and a namespace clear reset by epoch instead of walking entries.
5. **Pattern deletion that does not stall.** A pattern delete over a large L1 walks every key. Record
   the pattern as a pending filter that reads check immediately, then sweep matching entries in
   bounded chunks across ticks, and remove the filter when the sweep completes. Readers never see a
   doomed entry and no single tick does unbounded work.
6. **No per-entry timers** (phase 3).

### 8.9 Start-up and footprint

- The root entry performs no work at import beyond defining constants. Environment parsing and codec
  registration happen in `setup/` or on first use.
- Adapters and native codecs load only from their own subpaths.
- Measure import time, install size, dependency count and bundled size; enforce budgets in CI.

### 8.10 Engine hygiene for hot functions

- Fixed object shapes: `ResolvedOptions` and internal records are created with every field present.
- One call signature per hot function; no optional-argument variants on the hit path.
- No closures, spreads, destructuring with defaults, `arguments`, `try`/`finally` or `delete` on the
  hit path.
- Slots are small integers; link arrays are typed arrays.
- One `Map` keyed by string. Do not mix string and number keys in the same map.

### 8.11 What not to do

- **No native or WebAssembly core.** Crossing the boundary costs more than the JS lookup, values would
  have to cross as bytes, and Workers cannot load native code. An off-heap store may be explored later
  as an optional adapter behind the store contract.
- **No hand-written hash table in place of `Map`** without a benchmark that beats it; the engine caches
  string hashes.
- **No worker-thread L1.** Every hit would pay a structured clone.

### 8.12 Gate

Every correctness test from phase 2 passes. Each row of the budget table has a measured value. The
ledger is complete. The performance gate reports the warm-read and herd regressions from 0.6.3 as
resolved, or the remaining cost is explained with a profile.

---

## 9. Phase 5: extension model and light install

Principle: **nothing about a backend, a codec, a policy, a port, a prefix or a credential is fixed in
core.** Each is a default constant, an option, or an adapter.

### 9.1 Contracts and capabilities

`CacheStore` stays minimal: `get`, `set`, `delete`, `has`, `clear`. Everything else is an optional
capability with a type guard, so a ten-line custom store is valid and a rich store is fully used.

| Capability | Adds | Used for |
|---|---|---|
| `EncodedStore` | `getEncoded`, `setEncoded` | Skip re-encoding between layers |
| `SyncReadable` | `getSync` | L1 fast path |
| `BatchStore` | `getMany`, `setMany`, `deleteMany` | Batch API, auto-batching |
| `PatternDeletable` | `deleteByPattern` | Pattern invalidation |
| `TagStore` | tag version read and bump | Tag invalidation |
| `AtomicPublishStore` | `publishIfOwner` | Lease-checked writes |
| `InspectableStore` | `inspect` | Dashboard key explorer |
| `StatsCapable` | `stats` | Metrics gauges |
| `Describable` | `describe(): { kind, label, details }` | Dashboard and config view text |
| `Closable` | `close` | Shutdown |

When a store lacks a capability the cache either uses a documented fallback or throws a typed
`UnsupportedCapabilityError` at configuration time, never silently at request time.

### 9.2 Registries

- `registerCodec(codec)`: a codec declares `name`, a 4-byte `tag`, `compress`, `decompress(input,
  maxOutputBytes)`. Built-in tags are reserved; a duplicate tag throws at registration. A record whose
  tag has no registered codec is a cache miss and increments a counter. Built-in `lz4` and `snappy`
  register themselves from `lazy-layers-cache/codecs/lz4` and `/codecs/snappy`, loading the native
  module only when imported. `gzip` and `zstd` (where Node provides it) need no dependency.
- `registerEvictionPolicy(name, factory)` and `registerAdmissionPolicy(name, factory)`.
- Options accept a registered name or an instance, so configuration can stay plain data.

### 9.3 Injected services

`clock`, `logger`, `idSource`, `scheduler`, `metrics`. Defaults are provided by `setup/`. Tests inject
fakes; no test sleeps on real time for policy or TTL logic.

### 9.4 Package layout

```
lazy-layers-cache                 core + memory L1 + HC1 (msgpackr); createCache, setupCache
lazy-layers-cache/redis           RedisStore, RedisEventBus, redis lock      peer: ioredis
lazy-layers-cache/nats            NatsEventBus                               peer: @nats-io/*
lazy-layers-cache/rabbitmq        RabbitMQEventBus                           peer: amqplib
lazy-layers-cache/codecs/lz4      peer: lz4-napi
lazy-layers-cache/codecs/snappy   peer: snappy
lazy-layers-cache/cloudflare      unchanged surface
lazy-layers-cache/coordination    unchanged surface
lazy-layers-cache/transactions    unchanged surface
lazy-layers-cache/observability   collector, exporters, HTTP handler, dashboard
lazy-layers-cache/otel            OpenTelemetry bridge                       peer: @opentelemetry/api
lazy-layers-cache/testing         conformance kits
```

- Peers are declared in `peerDependencies` with `peerDependenciesMeta.optional = true`.
- `setupCache({ redis })` keeps working: it loads the Redis entry with a dynamic import and throws a
  `CacheSetupError` naming the exact install command when the peer is absent.
- The default compression tiers must not require a native module. With no native codec registered the
  tiers fall back to `zstd` or `gzip`. Reading an `HC1L` or `HC1S` record without its codec is a miss.
  Document that mixed fleets must install the same codecs before enabling them for writes.
- The root barrel shrinks to what an application needs. Redis capability constants, health parsers and
  serializer internals move to their subpaths. Old root exports remain for one minor as deprecated
  re-exports only where that does not pull a peer.
- Add `MIGRATION.md` with a before/after table for every moved import.

### 9.5 Conformance kits

`lazy-layers-cache/testing` exports `runStoreConformance(factory, capabilities)`,
`runEventBusConformance`, `runCodecConformance`, `runEvictionPolicyConformance`,
`runLockConformance`. Each built-in adapter passes its kit in CI. `CONTRIBUTING.md` gets a "write an
adapter in 30 minutes" walkthrough that ends with the kit passing. This is the main lever for outside
contributions: an adapter author never needs to read the orchestrator.

Gate: a project that installs only `lazy-layers-cache` and uses L1 has one dependency in its lockfile
from this package; `size-limit` budget for the root entry is set from the measured value and enforced.

---

## 10. Phase 6: features for scale

All of these are in scope for 8.0.0. They are built in three waves so each wave can ship in a
prerelease. An item moves out of 8.0.0 only if its tests or measurements show it is not ready.
Section 17 shows how this list closes the gap with Bentocache.

| Wave | Feature | Design notes |
|---|---|---|
| 1 | TTL jitter | `ttlJitter: 0.1` spreads expiry ±10% so keys written together do not expire together. Applied once at write through the injected random source. |
| 1 | Stale-while-revalidate | `swrMs`: after logical expiry and within `swrMs`, return the stale value immediately and refresh once in the background through the same singleflight and origin gate. Builds on the retention design of 8.3. |
| 1 | Soft timeout continues in the background | See 8.5. The stale value is returned; the loader finishes and stores its result. |
| 1 | Batch API | `getMany`, `setMany`, `deleteMany`. Uses `BatchStore` when present (Redis `MGET` and pipelines), otherwise bounded concurrency. `getOrSetMany(keys, loadMissing)` calls the loader once with the missing keys. |
| 1 | Namespaces | `cache.namespace('tenant:42')` returns a view sharing L1, budget and connections, with its own prefix. `clear()` on a view bumps the namespace version: O(1), one bus event. |
| 1 | Named caches | `createCaches({ users: {...}, sessions: {...} })` returns named instances that share one memory budget and one set of connections. The name is the `cache` metric label. |
| 1 | Readable durations | Accept `'2.5h'`, `'30s'`, `'500ms'` wherever a duration in milliseconds is accepted. Parse once in `resolveOptions`. A small internal parser; no dependency. |
| 1 | Pluggable logger | Replace the module-level console logger with an injected `Logger` per cache (`debug`, `info`, `warn`, `error` with structured fields). Compatible with pino-style loggers. No global logger state. |
| 2 | Early refresh | Probabilistic refresh before expiry, weighted by the measured loader duration, so hot keys refresh before they expire and without a herd. |
| 2 | Tag invalidation | `set(key, value, { tags })`, `invalidateTags([...])`. Tag versions: each entry stores the versions of its tags at write; a read compares against current versions (cached locally, bumped in L2, propagated on the bus). No key scans. Needs one new event type; older peers must ignore it safely. Verify with the mixed-version test. |
| 2 | Adaptive TTL | The loader receives a context whose `setOptions({ ttlMs, tags })` lets the TTL depend on the loaded data. |
| 2 | L2 read auto-batching | Opt-in. `get` calls issued in the same tick are sent as one `getMany`. Bounded batch size; never delays past the current tick. |
| 2 | OpenTelemetry spans | `lazy-layers-cache/otel` (section 11). |
| 3 | More stores | SQL (PostgreSQL, MySQL, SQLite), DynamoDB, filesystem, Upstash REST. Each is a subpath adapter that passes the store conformance kit. These are good first contributions; ship at least one in-tree as the worked example. |
| 3 | Redis Cluster certification | Hash-tag strategy exists. Add a cluster service to the integration suite, run the fault matrix, then lift the opt-in flag. |
| 3 | `s3-fifo` and `w-tinylfu` policies | Through the policy contract, with matrix results. |
| 3 | Sizing advice | A sampled ghost list estimates the hit ratio at 0.5 ×, 2 × and 4 × the current L1 size. Shown in the dashboard as "what if". Sampling keeps the cost bounded. |

Each feature needs: options in `ResolvedOptions`, events and metrics, a docs page, a unit suite, an
integration test where it touches L2 or the bus, and a row in the feature comparison table.

---

## 11. Phase 7: observability and dashboard

### 11.1 Metrics model

Core records into a built-in registry of counters, gauges and fixed-bucket histograms backed by typed
arrays. Exporters read the registry; core does not know which exporter is attached.

- `MetricsSink` contract for a custom sink.
- Exporters: Prometheus text (built in), OpenTelemetry metrics and spans (`/otel`), diagnostics channel
  (kept; add a tracing channel around `getOrSet` and the loader so APM tools build spans).
- One naming scheme: prefix `lazylayers` by default, configurable. Rename the diagnostics channel to
  match and keep the old name as an alias for one minor.
- Labels are bounded: `cache` (configured name), `layer`, `op`, `result`, `reason`, `codec`. Never a key.
- Latency timing is skipped entirely when no exporter and no dashboard is attached.

Metric catalogue

| Group | Metrics |
|---|---|
| Requests | `requests_total{op,result}` with result `hit_l1`, `hit_l2`, `miss`, `stale`, `negative`, `error`; `op_duration_seconds{op}` |
| Loader | `loader_total{result}`, `loader_duration_seconds`, `singleflight_total{role}`, `inflight_keys`, `inflight_waiters`, `origin_queue_depth`, `origin_rejected_total{reason}` |
| L1 | `l1_entries`, `l1_bytes`, `l1_budget_bytes`, `l1_target_bytes`, `memory_pressure_state`, `evictions_total{reason}` with reason `capacity`, `bytes`, `expired`, `pressure`, `invalidated`; `admission_total{result}`; `policy_walk_steps` |
| L2 | `l2_total{op,result}`, `l2_duration_seconds{op}`, `l2_gate_queue_depth`, `circuit_state{target}`, `circuit_transitions_total{target,to}` |
| Coordination | `lock_total{result}`, `lock_wait_seconds`, `publish_total{result}` |
| Invalidation | `bus_events_total{direction,type,result}`, `bus_lag_seconds`, `bus_queue_bytes`, `invalidation_trusted`, `trust_transitions_total` |
| Freshness | `stale_served_total{reason}`, `refresh_total{kind,result}`, `negative_entries` |
| Bytes | `codec_bytes_total{codec,direction}`, `codec_duration_seconds{codec,op}`, `codec_unknown_total` |
| Info | `info{version,policy,value_mode,l2,bus}` |

Ship a Grafana dashboard JSON and example alert rules built on these names (move
`audit/metrics/dashboard.json` and update it). Fleet-wide views belong in Prometheus and Grafana; the
built-in dashboard is a single-process tool and says so on screen.

### 11.2 Dashboard

Rebuild as a small source application under `src/observability/dashboard/` (plain TypeScript and CSS,
no framework needed at this size), bundled by a build script into one HTML asset with no external
requests. The server side stays a mountable request handler.

Nothing is hardcoded: the page first calls `GET {route}/api/describe`, which returns the cache name,
version, each layer's `describe()` output, the policy and codec names, the bus kind, and the capability
list. Panels render from that. A layer is labelled by what the adapter reports, not "Redis" or "LRU".
A panel whose capability is absent is not rendered.

Panels

1. **Health strip** — invalidation trusted or not, L2 and bus circuit state, memory pressure state, bus
   connection status, uptime, version. Each item links to its panel.
2. **Traffic** — requests per second, stacked result split (L1 hit, L2 hit, stale, negative, miss),
   p50, p95, p99 per operation.
3. **Origin protection** — loader calls against requests (the saved-work ratio), followers, origin
   queue depth, loader latency, errors and timeouts, lock contention.
4. **L1 memory** — bytes against budget and target over time, entries, evictions by reason, admission
   outcomes, pressure transitions, policy name and its counters, entry size and age histograms.
5. **L2** — latency by operation, errors, breaker timeline, gate queue, bytes written and read,
   compression ratio by codec.
6. **Invalidation** — published, received, duplicate and stale events, bus lag, retry queue, trust
   transitions with timestamps.
7. **Keys** — per layer when `InspectableStore` is present: prefix tree, TTL remaining, size, encoding,
   guarded value preview.
8. **Top keys** — most requested, most missed, largest. Opt-in, bounded top-K sketch, never exported as
   metric labels.
9. **Events** — live stream with type filters and pause.
10. **Configuration** — resolved options with defaults marked, adapter descriptions, capabilities.
11. **What if** — sizing advice, if that feature ships.

Security defaults
- Remove the default credentials and the `/observelazyily` alias. If the dashboard is enabled without
  credentials, generate a random token, print it once, and require it.
- Bind to loopback by default. Value preview is off unless `previewValues: true`; a `redact(key, value)`
  hook runs before any value leaves the process.
- Mutating endpoints (reset counters, invalidate key or pattern) are off unless
  `allowMutations: true`, and require a same-origin check.
- Keep the existing limits on stream clients, frame bytes and ring buffer size.

---

## 12. Invariants that every phase must keep

Put this list in `ARCHITECTURE.md` and add a test for each.

1. Accounted bytes never exceed the budget target after an operation returns.
2. Every auxiliary structure has a count limit and a byte limit.
3. A value written after an invalidation of the same key never loses to an older in-flight load.
4. While invalidation is untrusted, L1 is not read.
5. A corrupt or oversized record is a miss, never an exception to the caller and never a crash.
6. A failed replacement never leaves the previous value readable.
7. A returned value cannot be used to mutate retained cache bytes (`encoded` mode).
8. `close()` releases every timer, reservation and connection the cache created, and is idempotent.
9. L2 or bus failure degrades to a slower correct answer or a typed error; it never serves data known
   to be invalidated.
10. One loader call per key per process under concurrent `getOrSet`, and one per fleet when the
    distributed lock is healthy.
11. A 0.7 and an 8.0 instance interoperate on HC1 and on the event wire.

---

## 13. Phase 8: benchmarks, docs and the site

### 13.1 Competitors

`benchmarks/` gets its own `package.json` with every competitor pinned to an exact version. Before
writing any comparison, check each library's current version, maintenance status and documentation,
and record the date checked. Drop a library that is unmaintained; add one that has appeared.

In-memory libraries (compared against L1 only)

| Library | Why it is in the set |
|---|---|
| Plain `Map` | The ceiling: no eviction, no TTL. Shows the cost of each feature. |
| `lru-cache` | The reference LRU and the engine 0.7.0 used. |
| `quick-lru`, `tiny-lru` | Minimal LRUs; a lower bound on LRU overhead. |
| `mnemonist` `LRUCache` / `LRUMap` | Typed-array LRU; closest in design to the new slot table. |
| `toad-cache` | LRU and FIFO used inside Fastify. |
| `@isaacs/ttlcache`, `node-cache` | TTL-first caches without size eviction. |
| Any maintained SIEVE package on npm | Direct comparison of the same algorithm. Search at the time of writing. |

Layered and read-through libraries (compared against the full cache)

| Library | Why it is in the set |
|---|---|
| `bentocache` | The closest product: L1, L2, bus, grace, tags. The primary comparison. |
| `cacheable` | Two-layer cache with Redis synchronisation. |
| `cache-manager` | The most installed multi-store wrapper. |
| `keyv` | Store bridge that the two above build on; a baseline for adapter overhead. |
| `layered-loader` | In-memory plus Redis with loaders and notifications. |
| `@epic-web/cachified` | Read-through with stale-while-revalidate. |
| `async-cache-dedupe` | Request deduplication with optional Redis. |

Baselines and references

| Baseline | Why |
|---|---|
| No cache: direct loader call | Shows what the cache saves. |
| Hand-written Redis `GET` / `SET` with JSON | What a team writes without a library. |
| Redis client-side caching with tracking | A different architecture for the same problem. |
| Caffeine, Ristretto, moka, FusionCache | Other languages. Used only as published miss-ratio references on the same traces, clearly labelled, never as speed comparisons. |

Which suite applies to which class

| Suite | In-memory | Layered | Baselines |
|---|---|---|---|
| L1 operations | yes | yes, with L2 disabled | `Map` |
| Policy miss ratio | yes | — | references |
| Memory per entry, GC | yes | yes | `Map` |
| Herd on one process | — | yes | no cache |
| Footprint (install, import, bundle) | yes | yes | — |
| Single-instance application | — | yes | no cache, hand-written |
| Multi-instance simulation | — | yes | hand-written, client tracking |
| Failure behaviour | — | yes | hand-written |

Also run Bentocache's own benchmark scripts with this library added as a row, and report that result
alongside ours. A result in a competitor's harness is harder to dismiss.

### 13.2 Single-instance benchmarks

| Suite | Question | Method |
|---|---|---|
| `bench:l1` | How fast is a hit, a miss, a set, a delete, an eviction? | Fresh process per case, warm-up, at least 10 repeats, median with MAD and a bootstrap interval. Entry counts 1 thousand, 100 thousand, 1 million. Value sizes 64 B, 1 KiB, 16 KiB, 256 KiB. Both value modes. Hit ratios 50%, 90%, 99%. |
| `bench:policies` | Which policy misses least, at what CPU cost? | The matrix of 7.5, drawn as miss-ratio curves across cache sizes. |
| `bench:memory` | Bytes of overhead per entry; effect on GC pauses. | Fresh process, forced GC, heap and RSS at 100 thousand and 1 million entries; GC pause histogram from `perf_hooks`. |
| `bench:herd` | Loader calls and memory under N concurrent callers on one key, and on many keys. | Existing harness at 1 thousand, 10 thousand, 100 thousand callers, plus competitors. |
| `bench:codec` | Encode and decode time and stored bytes by payload shape. | Existing fixtures; add large and incompressible payloads; report event-loop delay during large compression. |
| `bench:footprint` | Install size, dependency count, import time, bundle size. | Scripted in a clean temporary project. |
| `bench:app` | What does a real service gain? | One small HTTP application, identical for every library, with a simulated database whose latency follows a fixed distribution. Open-loop load at fixed arrival rates (so slow responses do not hide queueing). Report requests served, p50 to p99.9, loader calls, CPU and RSS. |

### 13.3 Multi-instance simulation

Topology: 2, 4, 8 and 16 application processes on one host, one Redis in Docker, a separate load
generator process, a controlled origin. Because loopback Redis is unrealistically fast and hides the
value of L1, every scenario runs at three injected network delays between application and Redis:
0 ms, 1 ms and 5 ms (a proxy that adds latency, or traffic control in the container).

| Scenario | What happens | What is measured |
|---|---|---|
| Steady state | Read-mostly traffic with skewed key popularity, a low rate of writes. | Throughput, p50 to p99.9, L1 and L2 hit ratios, Redis commands per request, CPU per request. |
| Fleet cold start | Every instance starts empty and receives the same hot keys at once. | Loader calls per key across the fleet (ideal is 1), time until every instance serves from L1. |
| Invalidation propagation | Instance A writes; all others are reading that key. | Time from the write until the last instance stops serving the old value (p50, p99, max). Count of stale reads after the write. |
| Write storm on a hot key | Many instances write one key in quick succession. | Final value agreement across instances, event volume, dropped or duplicated events. |
| Rolling deploy | Instances restart one at a time under load. | Hit-ratio dip and recovery time, origin load during the dip. |
| Redis outage | Redis stops for 30 seconds, then returns. | Error rate, latency, stale values served, time to full recovery, any stale value served after recovery. |
| Bus partition | One instance loses the bus while others invalidate. | Stale reads on the isolated instance. For this library the count must be zero (trust state). |
| Slow Redis | Redis latency rises to 200 ms for a minute. | Whether request latency is bounded by timeouts and the breaker. |
| Memory-capped containers | Each instance has a 256 MiB limit and receives large values. | Whether a process is killed for memory; resident memory over time; eviction and rejection counts. |
| Mixed versions | Half the fleet runs 0.7.0, half 8.0.0. | Correctness of reads and invalidations in both directions. |

Run each scenario for every layered competitor that supports the needed pieces. Where a library lacks
one (no bus, no cross-process lock), run it anyway in its best documented configuration and state the
difference in the table.

Deterministic simulation (for correctness, not speed)

- An in-process harness runs several cache instances against a simulated store and bus with a virtual
  clock and a seeded scheduler. It can delay, reorder, duplicate and drop messages, and pause
  instances.
- Each run checks the invariants of section 12 after every step.
- A failure prints its seed; the seed reproduces the exact interleaving.
- CI runs a fixed set of seeds on every pull request and a large random set nightly.
- This requires the injected `Clock` and `Scheduler` of 9.3, which is one reason they exist.

### 13.4 Rules for every published number

- Same capacity, TTL, serialisation setting and feature set on both sides. State any feature a
  competitor lacks rather than quietly disabling ours.
- Configure each competitor the way its documentation recommends, then also in the way most favourable
  to it. Publish both.
- Every table links to raw JSON under `benchmarks/results/<version>/` and the environment manifest
  (hardware, OS, Node version, library versions, commit).
- Publish losses next to wins.
- One command reproduces everything: `npm run bench:all`. A GitHub Action lets anyone run it on a
  standard runner and attach the result to an issue using the "benchmark dispute" template.
- No absolute number in the README without its hardware and a link to the raw file.
- Results are regenerated for every minor release and kept per version.

### 13.5 Documentation

- New pages: eviction policies (with the "which policy" table), value modes, extending (stores, buses,
  codecs, policies, each ending in the conformance kit), metrics reference (generated from the
  catalogue), dashboard guide, migration from 0.7, batch API, SWR and early refresh, tags, namespaces.
- Migration guides from `lru-cache`, `bentocache` and `cache-manager`: the same small app before and
  after.
- Framework recipes: Hono (exists), Express, Fastify, NestJS, Next.js route handlers.
- API reference generated from TSDoc. Add an API report file checked into the repository so a pull
  request that changes the public surface shows a diff.
- Regenerate `llms.txt` and `llms-full.txt` from the docs build.

### 13.6 Site and launch

- Home page leads with three numbers, each linked to its raw result: L1 hit time, loader calls saved in
  a fleet cold start, install footprint.
- An interactive SIEVE visual: a queue, a hand, keys arriving; the reader toggles LRU and SIEVE on the
  same trace and watches the miss counts diverge. The site already has the drawing utilities.
- A comparison page: the feature matrix of section 17 with a "checked on" date per competitor and a
  link to the source of each claim.
- An article: "SIEVE in Node.js: what transfers from the paper and what does not", built on the policy
  matrix. Honest about the single-thread caveat and scan weakness.
- After release: ask the SIEVE project to add the library to its list of adopters; post to the Node and
  JavaScript communities with the article, not the README.

---

## 14. Phase 9: release gate

All must be true before `latest` moves to 8.0.0.

- [ ] `npm run ci` green on Node 20, 22, 24; unit suite green on Linux, macOS, Windows.
- [ ] Integration, fault and mixed-version suites green.
- [ ] Every invariant in section 12 has a passing test.
- [ ] Policy matrix published; default policy chosen by the rule in 7.5; decision recorded.
- [ ] Warm-read and herd scenarios at or better than the 0.6.2 numbers, or the gap explained.
- [ ] Every row of the budget table in 8.2 has a measured value; the optimisation ledger is complete.
- [ ] Allocation, round-trip and deoptimisation guards run in CI and pass.
- [ ] Single-instance and multi-instance results published for every competitor in 13.1.
- [ ] Deterministic simulation: fixed seeds pass on every pull request; nightly random seeds clean for a week.
- [ ] Every row of table 17.1 reads "Done", or its exception is recorded with evidence.
- [ ] No scenario in the performance gate worse than the 0.7.0 baseline beyond tolerance.
- [ ] Root install adds one dependency. `publint` and `arethetypeswrong` clean. Size budget met.
- [ ] Workers, Bun and Deno smoke jobs pass for the portable entries.
- [ ] No `any` in `src/`; no file over 400 lines without a recorded reason; lint and format clean.
- [ ] Every built-in adapter passes its conformance kit.
- [ ] Dashboard has no default credentials and no backend-specific text.
- [ ] `MIGRATION.md`, `CHANGELOG.md`, `ARCHITECTURE.md`, `ROADMAP.md`, docs and `llms` files updated.
- [ ] Benchmarks reproducible from one command; raw results committed for 8.0.0.
- [ ] Published from CI with npm provenance; git tag `v8.0.0`; GitHub release with notes.
- [ ] At least two prereleases were installed in a real application and ran for a week each.

---

## 15. What to remove, keep and add (summary)

Remove
- `lru-cache` dependency; hard dependencies on `ioredis`, `amqplib`, `@nats-io/*`, `lz4-napi`, `snappy`.
- The separate stale map and the per-hit stale copy; the per-hit validation pass for trusted bytes.
- The module-level logger; the 50 ms lock poll as the primary wait mechanism.
- `instanceof` checks on concrete stores; `any`; per-call option re-resolution.
- Environment reads outside `setup/env.ts`.
- Default dashboard credentials, the `/observelazyily` alias, hardcoded "Redis" and "LRU" labels.
- Version-named tests and CI steps; tracked raw audit receipts and heap snapshots.
- Root exports that exist only for internals (move, then deprecate).

Keep unchanged
- HC1 wire format and tags; invalidation event wire format.
- Mutation guards, generations, trust state, atomic publication, origin gate, decode limits.
- The memory budget and pressure model.
- The evidence policy for performance claims.

Freeze (move, do not extend)
- `transactions`, `coordination`, `cloudflare-events`. Revisit as separate packages after 1.0.

Add
- Slot table, policy and admission contracts, SIEVE, own LRU.
- Synchronous L1 path, `reference` value mode, `peekLocal`.
- Capability interfaces, registries, injected services, conformance kits.
- TTL jitter, SWR, batch API, namespaces, named caches, readable durations, pluggable logger; then
  early refresh, tags, auto-batching; then more stores.
- Combined Redis scripts, notification-based lock waits, one-copy encode, off-loop compression.
- Deterministic simulation harness; multi-instance benchmark scenarios.
- Metrics registry with histograms, OpenTelemetry bridge, rebuilt dashboard.
- Biome, TypeScript tests on `src/`, tiered CI, contributor documents, release automation.

---

## 16. Risks

| Risk | Mitigation |
|---|---|
| Scope is large for one release. | Build order in section 1; prereleases on the `next` tag; every phase leaves `main` releasable; no date is promised. |
| Refactor breaks a subtle race protection. | Characterization tests first; moves and behaviour changes never share a commit; invariant tests. |
| SIEVE underperforms on real user workloads. | Gate in 7.5; `lru` stays available; policy is one option. |
| `reference` mode leads to mutated cached objects. | Not the default; dev-mode deep freeze; documented plainly. |
| Optional peers confuse installs. | Setup errors name the exact install command; migration table; codemod-free moves. |
| Benchmarks are disputed. | Pinned versions, raw data, one-command reproduction, dispute template, published losses. |
| Mixed-fleet codec mismatch after native codecs become optional. | Unknown tag is a miss with a counter and a dashboard warning; rollout note in the migration guide. |

---

## 17. Position against Bentocache

Bentocache is the closest product and the primary comparison. The left column below comes from its
README. The right columns come from reading this repository at 0.7.0. Before publishing any of this,
re-check each Bentocache row against its documentation and record the date; a feature missing from a
README is not proof that it is missing from the library.

### 17.1 Their headline features: where this library stands

| Bentocache feature | This library at 0.7.0 | Status | Where it is planned |
|---|---|---|---|
| Multi-tier caching (L1 + L2) | Yes | Done | — |
| Local cache synchronisation over a bus | Redis Pub/Sub, RabbitMQ, NATS Core, NATS JetStream, Durable Object broadcast, MongoDB change streams | Done | — |
| Bus retry queue | Yes, bounded by count and bytes | Done | — |
| Cache stampede protection | In-process singleflight, cross-process Redis lease with ownership-checked publication, waiter limits | Done | Faster in 8.5 and 8.6 |
| Grace period (serve stale when the store or loader fails) | `failSafe` with a bounded stale store | Done | Cheaper in 8.3 |
| Timeouts | Soft and hard. The soft timeout aborts the loader instead of letting it finish in the background. | Partial | 8.5, wave 1 |
| Stale-while-revalidate | No | Pending | Wave 1 |
| Namespaces with `clear()` | Only a key prefix chosen at setup. No namespace views. | Pending | Wave 1 |
| Tagging and delete by tag | No | Pending | Wave 2 |
| Named caches | No. Separate instances must be created and wired by hand. | Pending | Wave 1 |
| Events | One typed event stream through `on(handler)`, about 30 event types | Done | Allocation-free when unused, 8.3 |
| OpenTelemetry package | Diagnostics channel only; no span instrumentation package | Pending | Section 11, wave 2 |
| Prometheus and Grafana dashboard | Built-in Prometheus endpoint with counters only; a Grafana JSON exists under `audit/metrics` | Partial | Section 11 |
| Many drivers (Redis, Upstash, SQL databases, DynamoDB, filesystem, memory, Vercel KV) | Memory, Redis, Cloudflare KV, Durable Objects. No SQL, DynamoDB, filesystem or Upstash REST. | Partial | Wave 3, conformance kit |
| Easy to add a driver | `CacheStore` interface exists; no conformance kit or guide | Partial | 9.5 |
| Readable TTL strings (`'2.5h'`) | Milliseconds only | Pending | Wave 1 |
| Pluggable logger (pino) | Module-level console logger shared by all caches | Pending | Wave 1 |
| Documentation with JSDoc | Documentation site exists; TSDoc coverage is uneven | Partial | 3.2, 13.5 |

Count: 6 done, 5 partial, 7 pending. After 8.0.0 every row should read "Done".

### 17.2 What this library has that their README does not list

Each of these exists in the code today. Treat "not listed" as a prompt to verify, not as a claim.

| Capability | What it does | Source |
|---|---|---|
| Memory-aware eviction | L1 is bounded in bytes, not only entries. A shared budget across caches reads container and system memory signals (including pressure stall information), lowers its target under pressure, evicts in bounded steps and recovers gradually. | `memoryBudget.ts`, `memorySignals.ts` |
| Admission control | When L1 is full, a new entry must be worth more per byte than sampled victims, by recent access frequency. Oversized entries are rejected before allocation. | `memoryStore.ts` |
| Size-tiered compression | Chooses none, LZ4, Snappy, Zstandard or gzip by payload size, and stores raw when compression saves under 15%. Codec can differ per layer. | `codecs.ts`, `serializer.ts` |
| Compact wire format | MessagePack with a 4-byte tag; smaller than JSON envelopes. | `serializer.ts`, `benchmarks/` |
| Hostile-payload limits | Bounds on encoded size, expanded size, nesting and collection length, checked before decoding. | `decodeValidation.ts` |
| Ownership-checked publication | A loaded value is written to Redis only if the writer still holds the lease, in one server-side step, with lease renewal and loss detection. | `redisStore.ts`, `distributedLock.ts` |
| Origin load gate | Caps concurrent loader executions and queued keys per process, with a queue timeout. | `originLoadGate.ts` |
| Negative caching | Remembers "not found" for a short bounded time. | `hybridCache.ts` |
| Circuit breakers and an L2 operation gate | L2 and bus failures open a breaker; queued L2 work is bounded. | `circuitBreaker.ts`, `l2OperationGate.ts` |
| Invalidation trust state | When the bus disconnects, L1 is not read until it has been reconciled, so a missed invalidation cannot be served. | `hybridCache.ts` |
| Generations | Per-key versions reject late or out-of-order events and loads. | `hybridCache.ts` |
| Cross-instance L1 priming | A successful load can warm peers' L1 through the bus, with a size ceiling. | `hybridCache.ts` |
| Pattern invalidation | `invalidateByPattern('tenant:42:*')` across L1, L2 and peers. | `hybridCache.ts`, `redisStore.ts` |
| Redis capability and health discovery | Detects server version, ACL gaps and available commands at start-up. | `redisCapabilities.ts`, `redisHealth.ts` |
| Cloudflare Workers runtime | Worker-safe entry, KV store, Durable Object coordination, Queue-based invalidation. | `src/cloudflare/`, `src/coordination/` |
| Built-in live dashboard | Key inspector, live events, configuration view, with bounded resource use. | `src/observability/` |
| Coordination without Redis | Locks, counters and rate limits on Durable Objects or MongoDB. | `src/coordination/` |
| Fault and audit harness | Docker-based correctness, load and fault tests with raw results. | `audit/`, `benchmarks/` |

### 17.3 What 8.0.0 adds beyond parity

- Pluggable eviction with SIEVE, with published miss-ratio curves per workload.
- A synchronous L1 read and a `reference` value mode.
- Fewer Redis round trips per miss, and notification-based lock waits.
- One runtime dependency at the root.
- Conformance kits for stores, buses, codecs and policies.
- A deterministic simulation harness for multi-instance correctness.
- Sizing advice from a sampled ghost list.

### 17.4 How to say it

Lead with the row a reader can verify in a minute: the benchmark they can run, the dependency count
they can see in their lockfile, the stale-read count in the bus-partition scenario. Do not describe a
competitor as lacking something without the link and date that prove it.
