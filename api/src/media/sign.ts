/**
 * Signed media links.
 *
 * Three kinds of token, all HMAC-SHA256 over the values they authorise, base64url
 * encoded and compared in constant time:
 *
 *   media token — `GET /v1/media/<assetId>?variant=..&exp=..&sig=..` (download)
 *   relay token — `GET /v1/media/relay/<workspaceId>/<assetId>?exp=..&sig=..` (TikTok)
 *   part token  — `PUT /v1/media/part?assetId=..&part=..&exp=..&sig=..` (upload)
 *
 * The purpose string is part of the MAC, so a part token can never be replayed
 * as a download token. The key is `mediaSigningKey` from env.ts (MEDIA_URL_SECRET,
 * falling back to TOKEN_ENCRYPTION_KEY); when it is absent the helpers throw
 * instead of handing out unsigned URLs.
 */

import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { env, mediaSigningKey } from '../env.js';
import { constantTimeEquals } from '../lib/crypto.js';
import { ApiError, forbidden } from '../lib/errors.js';

/** Links are short-lived: long enough for a provider to fetch, useless later. */
export const DEFAULT_MEDIA_TTL_SECONDS = 15 * 60;
const MAX_TTL_SECONDS = 24 * 60 * 60;
/**
 * TikTok gives up on a download an hour after it starts one, and may not start at once.
 * A relay link never lives shorter than this, whatever the configured lifetime.
 */
const MIN_RELAY_TTL_SECONDS = 2 * 60 * 60;

function signingKey(): Buffer {
  if (!mediaSigningKey) {
    throw new ApiError(
      503,
      'media_signing_unavailable',
      'Signed media links are not configured on this server. Set MEDIA_URL_SECRET.',
    );
  }
  return mediaSigningKey;
}

function mac(purpose: string, parts: readonly (string | number)[]): string {
  return createHmac('sha256', signingKey())
    .update([purpose, ...parts.map(String)].join('.'))
    .digest('base64url');
}

function secondsFromNow(ttlSeconds: number): number {
  const ttl = Number.isFinite(ttlSeconds)
    ? Math.min(Math.max(Math.floor(ttlSeconds), 1), MAX_TTL_SECONDS)
    : DEFAULT_MEDIA_TTL_SECONDS;
  return Math.floor(Date.now() / 1000) + ttl;
}

function notExpired(exp: number): boolean {
  return Number.isFinite(exp) && exp > Math.floor(Date.now() / 1000);
}

/** The public origin signed links are built on: MEDIA_PUBLIC_BASE, else API_PUBLIC_URL. */
export function mediaPublicBase(): string {
  return (env.MEDIA_PUBLIC_BASE ?? env.API_PUBLIC_URL).replace(/\/+$/, '');
}

export function signMediaToken(input: { assetId: string; variant: string; exp: number }): string {
  return mac('media', [input.assetId, input.variant, input.exp]);
}

export function verifyMediaToken(input: {
  assetId: string;
  variant: string;
  exp: number;
  sig: string;
}): boolean {
  if (!input.sig || !notExpired(input.exp)) return false;
  const expected = signMediaToken({
    assetId: input.assetId,
    variant: input.variant,
    exp: input.exp,
  });
  return constantTimeEquals(expected, input.sig);
}

export function signPartToken(input: { assetId: string; part: number; exp: number }): string {
  return mac('part', [input.assetId, input.part, input.exp]);
}

export function verifyPartToken(input: {
  assetId: string;
  part: number;
  exp: number;
  sig: string;
}): boolean {
  if (!input.sig || !Number.isInteger(input.part) || input.part < 1) return false;
  if (!notExpired(input.exp)) return false;
  const expected = signPartToken({ assetId: input.assetId, part: input.part, exp: input.exp });
  return constantTimeEquals(expected, input.sig);
}

/**
 * A signed download URL. MEDIA_PUBLIC_BASE already ends in `/api` (the web dev
 * server proxies that to the API root), so `/v1/media/...` is appended to it.
 */
export function mediaPublicUrl(input: {
  assetId: string;
  variant: string;
  ttlSeconds?: number;
}): string {
  const exp = secondsFromNow(input.ttlSeconds ?? DEFAULT_MEDIA_TTL_SECONDS);
  const sig = signMediaToken({ assetId: input.assetId, variant: input.variant, exp });
  const query = new URLSearchParams({
    variant: input.variant,
    exp: String(exp),
    sig,
  });
  return `${mediaPublicBase()}/v1/media/${input.assetId}?${query.toString()}`;
}

interface RelayClaims {
  workspaceId: string;
  assetId: string;
  exp: number;
}

function signRelayToken(claims: RelayClaims): string {
  return mac('relay', [claims.workspaceId, claims.assetId, claims.exp]);
}

export function verifyRelayToken(claims: RelayClaims & { sig: string }): boolean {
  if (!claims.sig || !notExpired(claims.exp)) return false;
  return constantTimeEquals(signRelayToken(claims), claims.sig);
}

/**
 * The link TikTok fetches a photo from: on this API's own domain, which can be verified
 * with TikTok, unlike the bucket's. Always API_PUBLIC_URL and never MEDIA_PUBLIC_BASE,
 * which may be the web app's domain and a proxy.
 */
export function mediaRelayUrl(input: { workspaceId: string; assetId: string }): string {
  const exp = secondsFromNow(Math.max(env.MEDIA_SIGNED_URL_TTL_SECONDS, MIN_RELAY_TTL_SECONDS));
  const sig = signRelayToken({ ...input, exp });
  const base = env.API_PUBLIC_URL.replace(/\/+$/, '');
  return `${base}/v1/media/relay/${input.workspaceId}/${input.assetId}?exp=${exp}&sig=${sig}`;
}

/** A signed URL the browser PUTs one part of an upload to. */
export function partUploadUrl(input: {
  assetId: string;
  part: number;
  ttlSeconds?: number;
}): string {
  const exp = secondsFromNow(input.ttlSeconds ?? DEFAULT_MEDIA_TTL_SECONDS);
  const sig = signPartToken({ assetId: input.assetId, part: input.part, exp });
  const query = new URLSearchParams({
    assetId: input.assetId,
    part: String(input.part),
    exp: String(exp),
    sig,
  });
  return `${mediaPublicBase()}/v1/media/part?${query.toString()}`;
}

/** `assetId.part.exp.sig`, so the part route can hand the service one string. */
export function encodePartToken(input: {
  assetId: string;
  part: number;
  exp: number;
  sig: string;
}): string {
  return [input.assetId, String(input.part), String(input.exp), input.sig].join('.');
}

export interface PartTokenClaims {
  assetId: string;
  part: number;
  exp: number;
  sig: string;
}

/**
 * Accepts the dotted form above or a raw query string, so a caller can pass
 * `request.url.split('?')[1]` straight through.
 */
export function decodePartToken(token: string): PartTokenClaims | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) return null;

  let assetId: string | undefined;
  let part: string | undefined;
  let exp: string | undefined;
  let sig: string | undefined;

  if (trimmed.includes('=')) {
    const params = new URLSearchParams(trimmed);
    assetId = params.get('assetId') ?? undefined;
    part = params.get('part') ?? undefined;
    exp = params.get('exp') ?? undefined;
    sig = params.get('sig') ?? undefined;
  } else {
    const pieces = trimmed.split('.');
    if (pieces.length !== 4) return null;
    [assetId, part, exp, sig] = pieces as [string, string, string, string];
  }

  if (!assetId || !part || !exp || !sig) return null;
  if (!z.uuid().safeParse(assetId).success) return null;
  const partNumber = Number(part);
  const expires = Number(exp);
  if (!Number.isInteger(partNumber) || partNumber < 1) return null;
  if (!Number.isFinite(expires)) return null;
  return { assetId, part: partNumber, exp: expires, sig };
}

/** Verifies an encoded part token, throwing the 403 the route should return. */
export function requirePartToken(token: string): PartTokenClaims {
  const claims = decodePartToken(token);
  if (!claims || !verifyPartToken(claims)) {
    throw forbidden('That upload link is invalid or has expired.');
  }
  return claims;
}
