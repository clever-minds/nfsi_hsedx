import crypto from 'crypto';
import { env } from '../config/env';

const PROTECTED_EXT_RE = /\.(mp4|webm|ogv|mp3|m4a|wav|ogg|pdf|ppt|pptx|pps|ppsx|odp)$/i;

/** Returns true if a path points to a protected internal course file (video/PDF/PPT/audio) under /uploads/. */
export function isProtectedMediaPath(rawPath: string): boolean {
  const clean = rawPath.split('?')[0].split('#')[0].trim().replace(/^\/+/, '');
  return clean.startsWith('uploads/') && !clean.startsWith('uploads/branding/') && PROTECTED_EXT_RE.test(clean);
}

function normalizeUploadPath(rawPath: string): string {
  const noQuery = rawPath.split('?')[0].split('#')[0].trim();
  const withSlash = noQuery.startsWith('/') ? noQuery : `/${noQuery}`;
  return withSlash.startsWith('/uploads/') ? withSlash : `/uploads/${withSlash.replace(/^\/+/, '')}`;
}

function computeSig(normalizedPath: string, exp: number): string {
  return crypto
    .createHmac('sha256', env.JWT_ACCESS_SECRET)
    .update(`${normalizedPath}:${exp}`)
    .digest('base64url');
}

/**
 * Appends a short-lived HMAC token (`?exp=...&sig=...`) to internal protected
 * `/uploads/media/*` URLs so `<video>` and `<iframe>` can stream them while
 * blocking direct/anonymous/shared downloads.
 */
export function signMediaUrl(rawUrl: string | null | undefined, ttlSeconds = 3600): string | null | undefined {
  if (!rawUrl) return rawUrl;
  const trimmed = rawUrl.trim();
  if (!trimmed) return rawUrl;

  // Leave external URLs (e.g. YouTube) and already-tagged [EN]/[HI] blocks untouched.
  if (trimmed.includes('[EN]') || trimmed.includes('[HI]')) {
    return trimmed.replace(/(\/uploads\/[^\]\s?]+)/gi, (match) => {
      if (!isProtectedMediaPath(match)) return match;
      const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
      const sig = computeSig(match, exp);
      return `${match}?exp=${exp}&sig=${sig}`;
    });
  }

  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (!isProtectedMediaPath(trimmed)) return trimmed;

  const normalized = normalizeUploadPath(trimmed);
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = computeSig(normalized, exp);
  return `${normalized}?exp=${exp}&sig=${sig}`;
}

/** Verifies an HMAC signature on an `/uploads/media/*` request path. */
export function verifyMediaSignature(reqPath: string, expRaw: unknown, sigRaw: unknown): boolean {
  const exp = Number(expRaw);
  const sig = typeof sigRaw === 'string' ? sigRaw : '';
  if (!Number.isFinite(exp) || !sig) return false;
  if (exp < Math.floor(Date.now() / 1000)) return false;

  const normalized = normalizeUploadPath(`/uploads${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`);
  const expected = computeSig(normalized, exp);
  if (sig.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}
