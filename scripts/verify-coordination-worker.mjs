// Runs the Durable Object coordination example in the real Workers runtime (wrangler dev, local
// SQLite storage) and checks locks, counters, values, rate limits and persistence across a restart.
// Usage: npm run cloudflare:coordination:verify
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const config = 'examples/cloudflare-durable-object-coordination/wrangler.jsonc';
const port = 8800 + Math.floor(Math.random() * 100);
const base = `http://127.0.0.1:${port}`;
const state = mkdtempSync(join(tmpdir(), 'lazy-layers-coordination-'));
const wrangler = join(
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
);

function start() {
  const child = spawn(
    wrangler,
    ['dev', '--config', config, '--port', String(port), '--ip', '127.0.0.1', '--persist-to', state],
    {
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  return { child, output: () => output };
}

async function ready() {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok && (await res.json()).ok === true) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('wrangler dev did not become ready');
}

async function stop(run) {
  run.child.kill('SIGTERM');
  await new Promise((resolve) => {
    run.child.once('exit', resolve);
    setTimeout(resolve, 5000);
  });
}

const json = async (path, init) => (await fetch(base + path, init)).json();
let run = start();
try {
  await ready();

  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await fetch(`${base}/login?account=alice`)).status);
  assert.deepEqual(
    statuses,
    [200, 200, 200, 200, 200, 429],
    'the sixth login in a minute is refused',
  );
  assert.equal(
    (await fetch(`${base}/login?account=bob`)).status,
    200,
    'other accounts are not affected',
  );

  const attempts = await Promise.all(
    Array.from({ length: 10 }, (_, i) => json(`/lock?name=job&owner=w${i}`)),
  );
  assert.equal(
    attempts.filter((a) => a.acquired).length,
    1,
    'exactly one concurrent caller gets the lock',
  );
  const owner = `w${attempts.findIndex((a) => a.acquired)}`;
  assert.deepEqual(await json('/unlock?name=job&owner=nobody'), { released: false });
  assert.deepEqual(await json(`/unlock?name=job&owner=${owner}`), { released: true });

  const counts = await Promise.all(Array.from({ length: 20 }, () => json('/counter?name=visits')));
  assert.deepEqual(
    counts.map((c) => c.value).sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i + 1),
    'no lost increments',
  );
  await json('/value?key=greeting', { method: 'PUT', body: 'hello' });

  // Durable Object storage survives a restart of the runtime.
  await stop(run);
  run = start();
  await ready();
  assert.deepEqual(await json('/value?key=greeting'), { value: 'hello' });
  assert.equal((await json('/counter?name=visits')).value, 21);
  assert.equal(
    (await fetch(`${base}/login?account=alice`)).status,
    429,
    'the window survives the restart',
  );
  console.log(
    'Durable Object coordination verified in workerd: rate limit, lock, counter, values, persistence.',
  );
} catch (error) {
  console.error(run.output().slice(-3000));
  throw error;
} finally {
  await stop(run);
  rmSync(state, { recursive: true, force: true });
}
