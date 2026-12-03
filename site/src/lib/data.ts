/**
 * Landing-page FAQ: only the questions that stop someone from installing.
 * Rendered as HTML and as FAQPage JSON-LD at build time, so the structured
 * data always matches the visible text. Every other question lives in the
 * docs FAQ (/docs/faq).
 */

export const FAQS = [
  {
    q: 'Do I need Redis?',
    a: 'No. LazyLayers works as a standalone in-memory cache. Redis is optional, for applications that need a shared cache and refreshes coordinated across servers.',
  },
  {
    q: 'Does it work with my framework?',
    a: 'LazyLayers is framework-independent. Use it with Hono, Express, Fastify or any other Node.js application, and in Cloudflare Workers.',
  },
  {
    q: 'What happens if my database goes down?',
    a: 'With fail-safe enabled, LazyLayers returns the last good value it kept for that key, 30 seconds past expiry by default. Requests can still fail when no usable value exists.',
  },
  {
    q: 'Does it work on Cloudflare Workers?',
    a: 'Yes. LazyLayers has a Worker-safe entry point with Cloudflare KV support. KV is eventually consistent and has no Redis-style loader lease across isolates, so different isolates can each load the same missing key.',
  },
];
