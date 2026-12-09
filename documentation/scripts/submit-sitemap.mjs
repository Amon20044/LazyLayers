#!/usr/bin/env node
// Runs after every deploy (npm "postdeploy" here and in the site repo).
//
// 1. Reads the live https://layerscache.com/sitemap.xml. The site Worker builds it
//    on each request from the site build and the docs build, so it already lists
//    every page of the deploy that just went out.
// 2. Checks every URL in it: 200, no redirect, a canonical that points to itself.
// 3. Sends new or changed URLs (by lastmod) to IndexNow, which Bing, Yandex,
//    Seznam and Naver share. State lives in .indexnow-state.json next to this script.
// 4. Resubmits the sitemap to Google Search Console when GSC_SERVICE_ACCOUNT points
//    to a service account key file whose account is an owner of the property.
//    Without it, Google rereads the sitemap on its own schedule.
//
// Flags: --dry-run (check only, submit nothing), --all (send every URL to IndexNow).

import { createSign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const ORIGIN = 'https://layerscache.com';
const SITEMAP = `${ORIGIN}/sitemap.xml`;
const INDEXNOW_KEY = '2edc90c5f19efb23c5b7bfa3745d1a4a';
const STATE = new URL('./.indexnow-state.json', import.meta.url);
const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry-run');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchSitemap() {
  // A deploy can take a few seconds to reach every location.
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(SITEMAP, { headers: { 'cache-control': 'no-cache' } });
    if (res.ok) return res.text();
    if (attempt === 6) throw new Error(`${SITEMAP} answered ${res.status}`);
    await sleep(5000);
  }
}

function parse(xml) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, block]) => ({
    loc: block.match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim(),
    lastmod: block.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() ?? '',
  }));
}

async function check(url) {
  const res = await fetch(url, { redirect: 'manual' });
  if (res.status !== 200) return `${res.status}${res.headers.get('location') ? ` -> ${res.headers.get('location')}` : ''}`;
  if (/noindex/i.test(res.headers.get('x-robots-tag') ?? '')) return 'X-Robots-Tag noindex';
  const html = await res.text();
  const canonical =
    html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/)?.[1] ??
    html.match(/<link[^>]+href="([^"]+)"[^>]+rel="canonical"/)?.[1];
  if (!canonical) return 'no canonical';
  if (canonical !== url) return `canonical is ${canonical}`;
  if (/<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(html)) return 'meta robots noindex';
  return '';
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function indexNow(urls) {
  if (!urls.length) return console.log('IndexNow: nothing new or changed since the last submission.');
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: new URL(ORIGIN).host,
      key: INDEXNOW_KEY,
      keyLocation: `${ORIGIN}/${INDEXNOW_KEY}.txt`,
      urlList: urls,
    }),
  });
  // 200 and 202 both mean accepted; 202 while the key is still being verified.
  if (res.status !== 200 && res.status !== 202) throw new Error(`IndexNow answered ${res.status}: ${await res.text()}`);
  console.log(`IndexNow: sent ${urls.length} URL(s), status ${res.status}.`);
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

async function googleToken(keyFile) {
  const key = JSON.parse(readFileSync(keyFile, 'utf8'));
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: key.client_email,
      scope: 'https://www.googleapis.com/auth/webmasters',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(key.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token request answered ${res.status}: ${await res.text()}`);
  return (await res.json()).access_token;
}

async function searchConsole() {
  const keyFile = process.env.GSC_SERVICE_ACCOUNT;
  if (!keyFile) {
    console.log('Search Console: GSC_SERVICE_ACCOUNT not set; Google rereads the sitemap on its own schedule.');
    return;
  }
  const property = process.env.GSC_PROPERTY ?? 'sc-domain:layerscache.com';
  const token = await googleToken(keyFile);
  const res = await fetch(
    `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/sitemaps/${encodeURIComponent(SITEMAP)}`,
    { method: 'PUT', headers: { authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`Search Console answered ${res.status}: ${await res.text()}`);
  console.log(`Search Console: resubmitted ${SITEMAP} to ${property}.`);
}

const entries = parse(await fetchSitemap());
const problems = entries.length ? [] : [`${SITEMAP}: no <url> entries`];
const seen = new Set();
for (const { loc } of entries) {
  if (!loc?.startsWith(`${ORIGIN}/`)) problems.push(`${loc}: not on ${ORIGIN}`);
  if (seen.has(loc)) problems.push(`${loc}: listed twice`);
  seen.add(loc);
}
const results = await pool(entries, 8, ({ loc }) => check(loc));
entries.forEach(({ loc }, i) => results[i] && problems.push(`${loc}: ${results[i]}`));

console.log(`Sitemap: ${entries.length} URLs in ${SITEMAP}.`);
if (problems.length) {
  console.error(`Sitemap: ${problems.length} problem(s), nothing submitted:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log('Sitemap: every URL answers 200 with a self-referencing canonical.');

let state = {};
try {
  state = JSON.parse(readFileSync(STATE, 'utf8'));
} catch {}
const changed = entries
  .filter(({ loc, lastmod }) => args.has('--all') || state[loc] !== lastmod)
  .map(({ loc }) => loc);

if (dryRun) {
  console.log(`Dry run: would send ${changed.length} URL(s) to IndexNow and resubmit the sitemap.`);
} else {
  await indexNow(changed);
  writeFileSync(STATE, `${JSON.stringify(Object.fromEntries(entries.map((e) => [e.loc, e.lastmod])), null, 2)}\n`);
  await searchConsole();
}
