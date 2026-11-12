import React from 'react';
import type { FaqItem } from '@/lib/seo';

/** Renders `code spans` in frontmatter text; everything else stays plain text. */
function inline(text: string): React.ReactNode[] {
  return text.split(/(`[^`]+`)/g).map((part, index) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
      <code key={index}>{part.slice(1, -1)}</code>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    ),
  );
}

/**
 * The page's frequently asked questions, rendered as plain headings and
 * paragraphs so the answers are in the HTML that crawlers and assistants read.
 */
export function PageFaq({ items }: { items: FaqItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="questions">
      <h2 id="questions">Questions</h2>
      {items.map((item) => (
        <div key={item.q}>
          <h3>{inline(item.q)}</h3>
          <p>{inline(item.a)}</p>
        </div>
      ))}
    </section>
  );
}

export function JsonLd({ data }: { data: string }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: data }} />;
}
