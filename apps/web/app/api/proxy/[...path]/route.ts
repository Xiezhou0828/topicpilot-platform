import { NextRequest, NextResponse } from "next/server";

const ALLOWED_PROXY_PREFIXES = [
  "/api/v2",
  "/api/v1/snapshot",
  "/api/v1/topic-intelligence",
  "/api/v1/analytics",
  "/api/v1/meta",
  "/api/v1/stocks",
  "/api/v1/topics",
];

const UPSTREAM_TIMEOUT_MS = 60_000;

const CACHEABLE_EOD_PREFIXES = [
  "/api/v2/topics",
  "/api/v2/topic-catalog",
  "/api/v2/home",
];

const PROXY_CACHE_FRESH_MS = 3 * 60_000;
const PROXY_CACHE_STALE_MS = 15 * 60_000;
const PROXY_CACHE_MAX_ENTRIES = 64;
const PROXY_CACHE_MAX_BYTES = 4 * 1024 * 1024;

type CachedProxyEntry = {
  body: ArrayBuffer;
  contentType: string;
  storedAt: number;
};

type UpstreamFetchResult = {
  status: number;
  contentType: string;
  body: ArrayBuffer;
};

type ProxyCacheStore = {
  entries: Map<string, CachedProxyEntry>;
  inFlight: Map<string, Promise<UpstreamFetchResult>>;
};

const globalForProxyCache = globalThis as typeof globalThis & {
  __tpProxyCacheStore?: ProxyCacheStore;
};

const proxyCacheStore: ProxyCacheStore =
  globalForProxyCache.__tpProxyCacheStore ??
  (globalForProxyCache.__tpProxyCacheStore = {
    entries: new Map<string, CachedProxyEntry>(),
    inFlight: new Map<string, Promise<UpstreamFetchResult>>(),
  });

function isCacheablePublicEodPath(pathname: string): boolean {
  return CACHEABLE_EOD_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function pruneProxyCache(now: number): void {
  for (const [key, entry] of proxyCacheStore.entries) {
    if (now - entry.storedAt > PROXY_CACHE_STALE_MS) {
      proxyCacheStore.entries.delete(key);
    }
  }
  while (proxyCacheStore.entries.size >= PROXY_CACHE_MAX_ENTRIES) {
    const oldestKey = proxyCacheStore.entries.keys().next().value;
    if (!oldestKey) break;
    proxyCacheStore.entries.delete(oldestKey);
  }
}

function fetchUpstreamCoalesced(
  targetUrl: URL,
  cacheKey: string,
  allowStore: boolean,
): Promise<UpstreamFetchResult> {
  const existing = proxyCacheStore.inFlight.get(cacheKey);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<UpstreamFetchResult> => {
    const upstreamResponse = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if ([301, 302, 303, 307, 308].includes(upstreamResponse.status)) {
      throw new Error("Upstream redirect is not allowed.");
    }
    const contentType =
      upstreamResponse.headers.get("content-type") || "application/json; charset=utf-8";
    const body = await upstreamResponse.arrayBuffer();

    if (
      allowStore &&
      upstreamResponse.status === 200 &&
      body.byteLength > 0 &&
      body.byteLength <= PROXY_CACHE_MAX_BYTES
    ) {
      const now = Date.now();
      pruneProxyCache(now);
      proxyCacheStore.entries.delete(cacheKey);
      proxyCacheStore.entries.set(cacheKey, {
        body,
        contentType,
        storedAt: now,
      });
    }

    return {
      status: upstreamResponse.status,
      contentType,
      body,
    };
  })().finally(() => {
    proxyCacheStore.inFlight.delete(cacheKey);
  });

  proxyCacheStore.inFlight.set(cacheKey, promise);
  return promise;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  // IPv4 private, loopback, and link-local (including cloud metadata) ranges.
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 unique local (fc00::/7) and link-local (fe80::/10).
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) {
    return true;
  }

  return false;
}

function resolveUpstreamOrigin(): string | null {
  const raw =
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ||
    process.env.PUBLIC_API_BASE_URL?.trim() ||
    "";
  if (!raw) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return null;
  if (isPrivateOrLocalHostname(parsed.hostname)) return null;

  return parsed.origin;
}

function isAllowedUpstreamPath(pathname: string): boolean {
  return ALLOWED_PROXY_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function buildSafeUpstreamUrl(
  origin: string,
  segments: string[],
  search: string,
): URL | null {
  if (!segments.length) return null;

  const encodedSegments: string[] = [];
  for (const segment of segments) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      segment.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(segment)
    ) {
      return null;
    }
    encodedSegments.push(encodeURIComponent(segment));
  }

  const normalizedPath = `/${encodedSegments.join("/")}`;
  if (!isAllowedUpstreamPath(normalizedPath)) {
    return null;
  }

  const target = new URL(`${normalizedPath}${search}`, origin);
  if (target.origin !== origin) return null;
  if (!isAllowedUpstreamPath(target.pathname)) return null;

  return target;
}

async function handleReadOnlyProxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const origin = resolveUpstreamOrigin();
  if (!origin) {
    return NextResponse.json(
      { detail: "Upstream API origin is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { path } = await context.params;
  const targetUrl = buildSafeUpstreamUrl(origin, path ?? [], request.nextUrl.search);
  if (!targetUrl) {
    return NextResponse.json(
      { detail: "Endpoint is not allowed by the read-only proxy." },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }

  const isGet = request.method !== "HEAD";
  const cacheable = isGet && isCacheablePublicEodPath(targetUrl.pathname);
  const bypassCache = request.headers.get("x-tp-bypass-cache") === "1";
  const cacheKey = targetUrl.toString();

  if (cacheable && !bypassCache) {
    const cached = proxyCacheStore.entries.get(cacheKey);
    if (cached) {
      const ageMs = Date.now() - cached.storedAt;
      if (ageMs <= PROXY_CACHE_FRESH_MS) {
        return new NextResponse(cached.body.slice(0), {
          status: 200,
          headers: {
            "Content-Type": cached.contentType,
            "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
            "X-Proxy-Cache": "HIT",
          },
        });
      }
      if (ageMs <= PROXY_CACHE_STALE_MS) {
        void fetchUpstreamCoalesced(targetUrl, cacheKey, true).catch(() => {});
        return new NextResponse(cached.body.slice(0), {
          status: 200,
          headers: {
            "Content-Type": cached.contentType,
            "Cache-Control": "public, max-age=30, stale-while-revalidate=300",
            "X-Proxy-Cache": "STALE",
          },
        });
      }
      proxyCacheStore.entries.delete(cacheKey);
    }
  }

  try {
    if (!isGet) {
      const upstreamResponse = await fetch(targetUrl, {
        method: "HEAD",
        headers: {
          Accept: "application/json",
        },
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if ([301, 302, 303, 307, 308].includes(upstreamResponse.status)) {
        throw new Error("Upstream redirect is not allowed.");
      }
      const contentType =
        upstreamResponse.headers.get("content-type") || "application/json; charset=utf-8";
      return new NextResponse(null, {
        status: upstreamResponse.status,
        headers: {
          "Content-Type": contentType,
          "Cache-Control": "no-store",
        },
      });
    }

    const result = await fetchUpstreamCoalesced(targetUrl, cacheKey, cacheable);
    return new NextResponse(result.body.slice(0), {
      status: result.status,
      headers: {
        "Content-Type": result.contentType,
        "Cache-Control":
          cacheable && result.status === 200
            ? "public, max-age=60, stale-while-revalidate=300"
            : "no-store",
        ...(cacheable ? { "X-Proxy-Cache": "MISS" } : {}),
      },
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    return NextResponse.json(
      {
        detail: isTimeout
          ? "Upstream API timed out."
          : "Upstream API is temporarily unreachable.",
      },
      {
        status: isTimeout ? 504 : 502,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return handleReadOnlyProxy(request, context);
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  return handleReadOnlyProxy(request, context);
}
