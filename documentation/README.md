# LazyLayers documentation

The documentation site uses Fumadocs and Next.js. Public pages live in `content/docs/`.

## Edit content

Verify behavior against `../src/` and `../test/`, then edit the page in `content/docs/`. Navigation lives in `content/docs/**/meta.json`.

Besides `title` and `description`, page frontmatter accepts three optional fields:

- `seoTitle`: the document title and structured-data headline, when the sidebar title is too short to say what the page answers.
- `faq`: a list of `{ q, a }`. The questions render at the end of the page and as FAQPage structured data, and are appended to the page's Markdown for `/llms-full.txt`.
- `howto`: `{ name, description?, steps: [{ name, text }] }`, for HowTo structured data on pages that are a procedure.

Every number in the docs must come from [BENCHMARKS.md](../BENCHMARKS.md) and say what it measures.

Keep the introduction and quickstart focused on the first successful cache integration. Put method signatures and exhaustive option details in the reference pages, and link to them from guides.

## Preview and validate

From the repository root:

```bash
npm run docs:dev
npm run docs:build
```

The development site runs at http://localhost:3000. The build compiles the MDX pages and generates their documentation routes.

The live `/llms.txt`, `/llms-full.txt`, and `/llms.mdx/docs/...` routes derive content from the same Fumadocs source.

The coordination entry point (added in 0.7.0) is documented in `content/docs/setups/coordination.mdx` and `content/docs/reference/coordination.mdx`; keep them aligned with `src/coordination` and `test/coordination.test.js`.

For the 0.6.3 cache changes, consult the [changelog](../CHANGELOG.md#063-2026-10-08), [audit](../audit/README.md) and [migration notes](../audit/migration.md). Keep resource limits, publication guarantees, KV consistency and readiness qualifications aligned with the source and regression tests. Documentation lint/type checks passed during the audit. The 0.6.3 Vercel production build completed all 108 static pages on its 2-core / 8 GiB build machine; the earlier local memory-budget failures remain documented in the [readiness report](../audit/12-production-readiness.md).
