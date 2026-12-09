# LazyLayers documentation

The documentation site uses Fumadocs and Next.js. Public pages live in `content/docs/`.

## Edit content

Verify behavior against `../src/` and `../test/`, then edit the page in `content/docs/`. Navigation lives in `content/docs/**/meta.json`.

Besides `title` and `description`, page frontmatter accepts four optional fields:

- `seoTitle`: the document title and structured-data headline, when the sidebar title is too short to say what the page answers. Keep it to 60 characters; " | LazyLayers" is added only when it still fits.
- `seoDescription`: the meta description, 130 to 160 characters, when the subtitle shown on the page is too short for a search result.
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

The coordination entry point is documented in `content/docs/setups/coordination.mdx` and `content/docs/reference/coordination.mdx`; keep them aligned with `src/coordination` and `test/coordination.test.js`.

## Deploy

The docs run as their own Cloudflare Worker, `layerscache-docs`, built with OpenNext. The site Worker in the private `site` repository serves layerscache.com and hands it `/docs`, `/_next`, `/api/search`, `/api/chat`, `/og`, `/llms.txt`, `/llms-full.txt` and `/llms.mdx` over a service binding. From this folder:

```bash
npm run preview   # build, then run it in the Workers runtime on localhost
npm run deploy    # build, fill the prerender cache and deploy
```

Every page is prerendered and served from the Worker's assets. The "Ask AI" chat at `/api/chat` calls an OpenCode Go plan and needs one secret:

```bash
npx wrangler secret put OPENCODE_API_KEY
```

`OPENCODE_GO_MODEL` picks a different Go model (the default is `claude-haiku-5-5`). Build with a full git clone, because page dates come from git history.

## Learn caching

The course in `content/docs/learn/` teaches caching in general, then shows how `getOrSet` handles each idea. Each lesson:

- opens with a short, quotable answer to the question in its title;
- states its level and what to read first, in a `**Level:**` line;
- explains the idea with plain TypeScript, Redis or PostgreSQL before the library;
- ends with a next lesson and a "Further reading" list of the sources it cites.

Add every new source to `learn/references.mdx` as well.
