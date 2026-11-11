import { DurableObject } from 'cloudflare:workers';
import {
  consumeRateLimit,
  createCoordinationObject,
  durableObjectCoordination,
  type CoordinationNamespaceLike,
  type CoordinationObjectHandler,
  type CoordinationOperation,
} from 'lazy-layers-cache/coordination';

// Redis-free coordination on the Workers Paid plan: locks, counters and rate limits are kept in
// SQLite-backed Durable Objects, sharded by key. Each object is single-threaded, so every
// operation is atomic and strongly consistent.

interface Env {
  COORDINATOR: CoordinationNamespaceLike;
}

export class Coordinator extends DurableObject<Env> {
  private readonly handler: CoordinationObjectHandler;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.handler = createCoordinationObject(ctx);
  }

  exec(op: CoordinationOperation, args: unknown[]): Promise<unknown> {
    return this.handler.exec(op, args);
  }

  alarm(): Promise<void> {
    return this.handler.alarm();
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const coordination = durableObjectCoordination({ namespace: env.COORDINATOR, shards: 4 });
    const url = new URL(request.url);
    const param = (name: string) => url.searchParams.get(name) ?? '';

    switch (url.pathname) {
      case '/login': {
        // Five attempts per minute per client address and account, across every Worker instance.
        const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
        const result = await consumeRateLimit(coordination, `rl:login:${ip}:${param('account')}`, { limit: 5, windowMs: 60_000 });
        return Response.json(result, { status: result.allowed ? 200 : 429 });
      }
      case '/lock':
        return Response.json({ acquired: await coordination.set(`lock:${param('name')}`, param('owner'), { ifAbsent: true, ttlMs: 30_000 }) });
      case '/unlock':
        return Response.json({ released: await coordination.delIfEquals(`lock:${param('name')}`, param('owner')) });
      case '/counter':
        return Response.json(await coordination.incr(`counter:${param('name')}`));
      case '/value':
        if (request.method === 'PUT') return Response.json({ written: await coordination.set(`value:${param('key')}`, await request.text(), { ttlMs: 60_000 }) });
        return Response.json({ value: await coordination.get(`value:${param('key')}`) });
      case '/health':
        return Response.json({ ok: await coordination.ping() });
      default:
        return new Response('Not found', { status: 404 });
    }
  },
};
