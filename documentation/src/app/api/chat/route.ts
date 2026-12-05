import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  tool,
  toUIMessageStream,
} from 'ai';
import { z } from 'zod';
import { source } from '@/lib/source';
import { Document, type DocumentData } from 'flexsearch';
import { ChatUIMessage, SearchTool } from '../../../components/ai/search';

interface CustomDocument extends DocumentData {
  url: string;
  title: string;
  description: string;
  content: string;
}
const searchServer = createSearchServer();

async function createSearchServer() {
  const search = new Document<CustomDocument>({
    document: {
      id: 'url',
      index: ['title', 'description', 'content'],
      store: true,
    },
  });

  const docs = await chunkedAll(
    source.getPages().map(async (page) => {
      if (!('getText' in page.data)) return null;

      return {
        title: page.data.title,
        description: page.data.description,
        url: page.url,
        content: await page.data.getText('processed'),
      } as CustomDocument;
    }),
  );

  for (const doc of docs) {
    if (doc) search.add(doc);
  }

  return search;
}

async function chunkedAll<O>(promises: Promise<O>[]): Promise<O[]> {
  const SIZE = 50;
  const out: O[] = [];
  for (let i = 0; i < promises.length; i += SIZE) {
    out.push(...(await Promise.all(promises.slice(i, i + SIZE))));
  }
  return out;
}

// Answers come from an OpenCode Go plan. Set OPENCODE_API_KEY as a Worker secret
// (wrangler secret put OPENCODE_API_KEY); OPENCODE_GO_MODEL picks another model.
const opencodeGo = createOpenAICompatible({
  name: 'opencode-go',
  baseURL: 'https://opencode.ai/inference/go/v1',
  apiKey: process.env.OPENCODE_API_KEY,
  headers: { 'User-Agent': 'layerscache-docs/1.0' },
});

/** Keep each request small: the plan has 5-hour, weekly and monthly limits. */
const MAX_MESSAGES = 12;
const MAX_OUTPUT_TOKENS = 1200;

/** System prompt, you can update it to provide more specific information */
const systemPrompt = [
  'You are an AI assistant for a documentation site.',
  'Use the `search` tool to retrieve relevant docs context before answering when needed.',
  'The `search` tool returns raw JSON results from documentation. Use those results to ground your answer and cite sources as markdown links using the document `url` field when available.',
  'If you cannot find the answer in search results, say you do not know and suggest a better search query.',
].join('\n');

export async function POST(req: Request, ctx: RouteContext<"/api/chat">) {
  const reqJson = await req.json();
  const messages: ChatUIMessage[] = (reqJson.messages ?? []).slice(-MAX_MESSAGES);
  // Go routes and caches by conversation. The browser gives every message a random
  // id, so the first one names the conversation.
  const session = String(reqJson.messages?.[0]?.id ?? crypto.randomUUID()).slice(0, 128);

  const result = streamText({
    model: opencodeGo.chatModel(process.env.OPENCODE_GO_MODEL ?? 'claude-haiku-5-5'),
    headers: { 'x-opencode-session': `layerscache-docs-${session}` },
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    stopWhen: stepCountIs(5),
    tools: {
      search: searchTool,
    },
    instructions: systemPrompt,
    messages: await convertToModelMessages<ChatUIMessage>(messages, {
      convertDataPart(part) {
        if (part.type === 'data-client')
          return {
            type: 'text',
            text: `[Client Context: ${JSON.stringify(part.data)}]`,
          };
      },
    }),
    toolChoice: 'auto',
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({ stream: result.stream }),
  });
}

const searchTool = tool({
  description: 'Search the docs content and return raw JSON results.',
  inputSchema: z.object({
    query: z.string(),
    limit: z.number().int().min(1).max(100).default(10),
  }),
  async execute({ query, limit }) {
    const search = await searchServer;
    return await search.searchAsync(query, { limit, merge: true, enrich: true });
  },
}) satisfies SearchTool;