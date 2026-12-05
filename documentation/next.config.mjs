import { readFileSync } from 'node:fs';
import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

// The docs show the library's version, read from the repository's package.json
// one level above this app. Passing it in here keeps the build inside this folder.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  env: { PACKAGE_VERSION: version },
};

export default withMDX(config);
