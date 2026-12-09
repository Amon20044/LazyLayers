// Writes src/generated/published.json: the date each docs page was first committed,
// used as datePublished in its structured data. Needs a full clone, like lastModified.
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('../content/docs/', import.meta.url).pathname;
const out = new URL('../src/generated/published.json', import.meta.url).pathname;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.mdx') ? [join(dir, e.name)] : []);
}

const dates = {};
for (const file of walk(root).sort()) {
  let first = '';
  try {
    first = execFileSync('git', ['log', '--follow', '--diff-filter=A', '--format=%cI', '--', file], { encoding: 'utf8' })
      .trim().split('\n').pop() ?? '';
  } catch {}
  if (first) dates[relative(root, file)] = new Date(first).toISOString();
}
writeFileSync(out, `${JSON.stringify(dates, null, 2)}\n`);
console.log(`page-dates: ${Object.keys(dates).length} pages`);
