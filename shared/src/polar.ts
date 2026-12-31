/**
 * Polar's hosted checkout and customer portal follow the visitor's system colour
 * scheme unless a `theme` query parameter says otherwise. Every user-facing Polar
 * URL we hand to a browser goes through here, so billing always opens in light
 * mode while the URL's existing query parameters (and hash) survive untouched.
 */
export function withPolarLightTheme(url: string): string {
  if (!/^https?:\/\//i.test(url)) return url;
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const rest = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const base = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const query = queryAt === -1 ? '' : rest.slice(queryAt + 1);
  const kept = query
    .split('&')
    .filter((pair) => pair.length > 0 && pair.split('=')[0]?.toLowerCase() !== 'theme');
  return `${base}?${[...kept, 'theme=light'].join('&')}${hash}`;
}
