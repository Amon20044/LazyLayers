import { source } from '@/lib/source';
import { llms } from 'fumadocs-core/source';
import { absoluteLinks, llmsHeader } from '@/lib/llms-header';

export const revalidate = false;

export function GET() {
  // Drop Fumadocs' own "# Documentation" heading; the header names the package.
  const index = llms(source).index().replace(/^# .*\n+/, '');

  return new Response(`${llmsHeader()}\n## Docs\n\n${absoluteLinks(index)}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
