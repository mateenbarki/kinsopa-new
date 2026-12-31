#!/usr/bin/env node
/**
 * Kinsopa's web app is client-rendered, so every URL would otherwise be served the
 * same index.html: the homepage's title, description and canonical. Crawlers and
 * link previews read that HTML before any JavaScript runs, so this copies the built
 * index.html once per public route with that page's head tags already in place.
 *
 * The tags come from src/lib/seo-pages.json, the same file the app reads at
 * runtime, so the served HTML and the rendered page cannot drift apart.
 *
 * Cloudflare Workers static assets serves /faq from faq/index.html
 * (`html_handling: auto-trailing-slash`, see wrangler.jsonc).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(webRoot, 'dist');
const config = JSON.parse(await readFile(join(webRoot, 'src', 'lib', 'seo-pages.json'), 'utf8'));
const template = await readFile(join(dist, 'index.html'), 'utf8');

const escapeHtml = (value) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function replaceContent(html, pattern, value) {
  if (!pattern.test(html)) {
    throw new Error(`prerender-meta: ${pattern} not found in dist/index.html`);
  }
  return html.replace(pattern, (_match, before, after) => `${before}${escapeHtml(value)}${after}`);
}

function render(path, page) {
  const url = path === '/' ? `${config.siteUrl}/` : `${config.siteUrl}${path}`;
  let html = template;
  html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(page.title)}</title>`);
  html = replaceContent(html, /(<meta name="description" content=")[^"]*(")/, page.description);
  html = replaceContent(html, /(<meta name="robots" content=")[^"]*(")/, page.robots ?? 'index,follow');
  html = replaceContent(html, /(<link rel="canonical" href=")[^"]*(")/, url);
  html = replaceContent(html, /(<meta property="og:title" content=")[^"]*(")/, page.title);
  html = replaceContent(html, /(<meta property="og:description" content=")[^"]*(")/, page.description);
  html = replaceContent(html, /(<meta property="og:url" content=")[^"]*(")/, url);
  html = replaceContent(html, /(<meta name="twitter:title" content=")[^"]*(")/, page.title);
  html = replaceContent(html, /(<meta name="twitter:description" content=")[^"]*(")/, page.description);
  return html;
}

const routes = Object.entries(config.pages);
for (const [path, page] of routes) {
  if (path === '/') continue;
  const directory = join(dist, path.replace(/^\//, ''));
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'index.html'), render(path, page));
}

console.log(`prerender-meta: route heads written for ${routes.map(([path]) => path).join(', ')}`);
