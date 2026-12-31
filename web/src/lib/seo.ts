import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import config from './seo-pages.json';

/**
 * One table for the public pages, read by the app at runtime and by
 * `scripts/prerender-meta.mjs` at build time so the served HTML and the rendered
 * page never disagree.
 */
export const SITE_URL = config.siteUrl;
export const SITE_NAME = config.siteName;
export const OG_IMAGE_URL = `${SITE_URL}${config.defaultImage}`;
export const OG_IMAGE_ALT = config.imageAlt;

export interface PageMetadata {
  title: string;
  description: string;
  robots: string;
  /** Absolute canonical URL, or null for pages that must not be indexed. */
  url: string | null;
}

const PUBLIC_PAGES = config.pages as Record<
  string,
  { title: string; description: string; robots?: string }
>;

function normalize(pathname: string): string {
  if (pathname === '/') return '/';
  return pathname.replace(/\/+$/, '');
}

/**
 * Public marketing and legal pages are indexable with their own canonical; every
 * other route (sign-in, onboarding, the app itself) is explicitly kept out of the
 * index.
 */
export function metadataForPath(pathname: string): PageMetadata {
  const path = normalize(pathname);
  const page = PUBLIC_PAGES[path];
  if (!page) {
    return {
      title: SITE_NAME,
      description: config.defaultDescription,
      robots: 'noindex, nofollow',
      url: null,
    };
  }
  return {
    title: page.title,
    description: page.description,
    robots: page.robots ?? 'index,follow',
    url: path === '/' ? `${SITE_URL}/` : `${SITE_URL}${path}`,
  };
}

function setMeta(selectorName: string, value: string | null): void {
  const existing = document.head.querySelector<HTMLMetaElement>(`meta[name="${selectorName}"]`);
  if (value === null) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.content = value;
    return;
  }
  const tag = document.createElement('meta');
  tag.name = selectorName;
  tag.content = value;
  document.head.appendChild(tag);
}

function setProperty(property: string, value: string): void {
  const existing = document.head.querySelector<HTMLMetaElement>(`meta[property="${property}"]`);
  if (existing) {
    existing.content = value;
    return;
  }
  const tag = document.createElement('meta');
  tag.setAttribute('property', property);
  tag.content = value;
  document.head.appendChild(tag);
}

function setCanonical(url: string | null): void {
  const existing = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!url) {
    existing?.remove();
    return;
  }
  if (existing) {
    existing.href = url;
    return;
  }
  const link = document.createElement('link');
  link.rel = 'canonical';
  link.href = url;
  document.head.appendChild(link);
}

/** Keeps the document head in step with the route after client-side navigation. */
export function usePageMetadata(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    const meta = metadataForPath(pathname);
    document.title = meta.title;
    setMeta('description', meta.description);
    setMeta('robots', meta.robots);
    setCanonical(meta.url);
    setProperty('og:title', meta.title);
    setProperty('og:description', meta.description);
    setProperty('og:url', meta.url ?? `${SITE_URL}${normalize(pathname)}`);
    setProperty('og:image', OG_IMAGE_URL);
    setMeta('twitter:title', meta.title);
    setMeta('twitter:description', meta.description);
    setMeta('twitter:image', OG_IMAGE_URL);
  }, [pathname]);
}
