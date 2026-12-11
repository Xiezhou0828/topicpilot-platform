import { NextResponse } from "next/server";

type UpstreamStockEod = {
  tradingDate?: string | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  close?: number | null;
  previousClose?: number | null;
  change?: number | null;
  changePct?: number | null;
  volume?: number | null;
  turnover?: number | null;
  adjustmentState?: string | null;
  observedAt?: string | null;
  retrievedAt?: string | null;
  dataStatus?: string | null;
};

type UpstreamTopicRelation = {
  topicId?: string;
  topicSlug: string;
  topicName: string;
  topicRole?: string | null;
  relationType?: string | null;
  relationWeight?: number | null;
};

type UpstreamStock = {
  instrumentId?: string;
  symbol?: string;
  code: string;
  name?: string | null;
  market?: string | null;
  exchange?: string | null;
  listing?: string | null;
  active?: boolean;
  enabled?: boolean;
  price?: number | null;
  changePct?: number | null;
  volume?: number | null;
  eod?: UpstreamStockEod | null;
  observedAt?: string | null;
  retrievedAt?: string | null;
  dataFreshness?: string | null;
  updateMode?: string | null;
  marketStatus?: string | null;
  mainTopic?: {
    name?: string | null;
    grade?: string | null;
    state?: string | null;
    lifecycle?: string | null;
  } | null;
  topicRelations?: UpstreamTopicRelation[] | null;
  ma20State?: string | null;
  ma60State?: string | null;
  technicalEvidence?: {
    above20MA?: boolean | null;
    above60MA?: boolean | null;
    ma20?: number | null;
    ma60?: number | null;
    breakoutState?: string | null;
    technicalState?: string | null;
  } | null;
  summary?: string | null;
};

type UpstreamStockPage = {
  items?: UpstreamStock[];
  total?: number;
  universe?: Record<string, number>;
};

type SlimStockItem = {
  code: string;
  symbol: string;
  name: string | null;
  market: string | null;
  exchange: string | null;
  listing: string | null;
  price: number | null;
  changePct: number | null;
  volume: number | null;
  eod: {
    tradingDate: string | null;
    open: number | null;
    high: number | null;
    low: number | null;
    close: number | null;
    previousClose: number | null;
    change: number | null;
    changePct: number | null;
    volume: number | null;
    turnover: number | null;
    retrievedAt: string | null;
    dataStatus: string | null;
  } | null;
  retrievedAt: string | null;
  dataFreshness: string | null;
  updateMode: string | null;
  mainTopic: {
    name: string;
    grade: string | null;
    state: string | null;
    lifecycle: string | null;
  } | null;
  topicRelations: Array<{
    topicId: string;
    topicSlug: string;
    topicName: string;
    topicRole: string | null;
    relationType: string | null;
    relationWeight: number | null;
  }>;
  ma20State: string | null;
  ma60State: string | null;
  technicalEvidence: {
    ma20: number | null;
    ma60: number | null;
  } | null;
  historyCoverage: Record<string, unknown>;
  summary: string | null;
};

type CatalogCachePayload = {
  items: SlimStockItem[];
  total: number;
  universe: Record<string, number>;
  generatedAt: string;
};

type CatalogCacheStore = {
  data: CatalogCachePayload | null;
  storedAt: number;
  inFlight: Promise<CatalogCachePayload> | null;
};

const CACHE_FRESH_MS = 5 * 60_000;
const CACHE_STALE_MS = 30 * 60_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

const globalForCatalogCache = globalThis as typeof globalThis & {
  __tpStockCatalogCache?: CatalogCacheStore;
};

const catalogCache: CatalogCacheStore =
  globalForCatalogCache.__tpStockCatalogCache ??
  (globalForCatalogCache.__tpStockCatalogCache = {
    data: null,
    storedAt: 0,
    inFlight: null,
  });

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
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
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

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function slimStock(raw: UpstreamStock): SlimStockItem {
  const rawEod = raw.eod ?? null;
  let slimEod: SlimStockItem["eod"] = null;
  if (rawEod) {
    const status = (rawEod.dataStatus ?? "").trim().toUpperCase();
    const suppressed = status === "NO_TRADE" || status === "SOURCE_CONFLICT";
    const close = numOrNull(rawEod.close);
    const previousClose = numOrNull(rawEod.previousClose);
    let change = numOrNull(rawEod.change);
    let changePct = numOrNull(rawEod.changePct);
    if (!suppressed && close !== null && previousClose !== null && previousClose > 0) {
      if (change === null) change = Number((close - previousClose).toFixed(4));
      if (changePct === null) {
        changePct = Number((((close - previousClose) / previousClose) * 100).toFixed(2));
      }
    }
    slimEod = {
      tradingDate: rawEod.tradingDate ?? null,
      open: numOrNull(rawEod.open),
      high: numOrNull(rawEod.high),
      low: numOrNull(rawEod.low),
      close,
      previousClose,
      change,
      changePct,
      volume: numOrNull(rawEod.volume),
      turnover: numOrNull(rawEod.turnover),
      retrievedAt: rawEod.retrievedAt ?? null,
      dataStatus: rawEod.dataStatus ?? null,
    };
  }

  const relations = Array.isArray(raw.topicRelations)
    ? raw.topicRelations.map((r) => ({
        topicId: r.topicId ?? r.topicSlug,
        topicSlug: r.topicSlug,
        topicName: r.topicName,
        topicRole: r.topicRole ?? null,
        relationType: r.relationType ?? null,
        relationWeight: numOrNull(r.relationWeight),
      }))
    : [];

  const mainTopic =
    raw.mainTopic && typeof raw.mainTopic.name === "string"
      ? {
          name: raw.mainTopic.name,
          grade: raw.mainTopic.grade ?? null,
          state: raw.mainTopic.state ?? null,
          lifecycle: raw.mainTopic.lifecycle ?? null,
        }
      : null;

  return {
    code: raw.code,
    symbol: raw.symbol ?? raw.code,
    name: raw.name ?? null,
    market: raw.market ?? null,
    exchange: raw.exchange ?? null,
    listing: raw.listing ?? null,
    price: numOrNull(raw.price),
    changePct: numOrNull(raw.changePct) ?? slimEod?.changePct ?? null,
    volume: numOrNull(raw.volume),
    eod: slimEod,
    retrievedAt: raw.retrievedAt ?? null,
    dataFreshness: raw.dataFreshness ?? null,
    updateMode: raw.updateMode ?? null,
    mainTopic,
    topicRelations: relations,
    ma20State: raw.ma20State ?? null,
    ma60State: raw.ma60State ?? null,
    technicalEvidence: raw.technicalEvidence
      ? {
          ma20: numOrNull(raw.technicalEvidence.ma20),
          ma60: numOrNull(raw.technicalEvidence.ma60),
        }
      : null,
    historyCoverage: {},
    summary: raw.summary ?? null,
  };
}

async function fetchPage(origin: string, offset: number): Promise<UpstreamStockPage> {
  const response = await fetch(
    `${origin}/api/v2/stocks?limit=1000&offset=${offset}&sort=symbolAsc`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`Upstream ${response.status} for /api/v2/stocks`);
  }
  return response.json() as Promise<UpstreamStockPage>;
}

async function fetchSlimCatalog(origin: string): Promise<CatalogCachePayload> {
  const first = await fetchPage(origin, 0);
  const items = (first.items ?? []).map(slimStock);
  const total = typeof first.total === "number" ? first.total : items.length;
  let offset = items.length;
  while (offset < total) {
    const next = await fetchPage(origin, offset);
    if (!next.items?.length) break;
    items.push(...next.items.map(slimStock));
    offset += next.items.length;
  }
  const universe: Record<string, number> = {
    ...(first.universe ?? {}),
    total:
      typeof first.universe?.total === "number" && Number.isFinite(first.universe.total)
        ? first.universe.total
        : total,
  };
  return {
    items,
    total,
    universe,
    generatedAt: new Date().toISOString(),
  };
}

function refreshCache(origin: string): Promise<CatalogCachePayload> {
  if (!catalogCache.inFlight) {
    catalogCache.inFlight = fetchSlimCatalog(origin)
      .then((fresh) => {
        catalogCache.data = fresh;
        catalogCache.storedAt = Date.now();
        return fresh;
      })
      .finally(() => {
        catalogCache.inFlight = null;
      });
  }
  return catalogCache.inFlight;
}

function filterPayload(
  payload: CatalogCachePayload,
  search: string,
  market: string,
  topic: string,
) {
  if (!search && !market && !topic) {
    return payload;
  }
  const q = search.toLocaleLowerCase("zh-TW");
  const filtered = payload.items.filter((item) => {
    if (market && item.market !== market) return false;
    if (topic && !item.topicRelations.some((r) => r.topicSlug === topic)) return false;
    if (q) {
      const haystack = `${item.code} ${item.name ?? ""}`.toLocaleLowerCase("zh-TW");
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
  return {
    items: filtered,
    total: filtered.length,
    universe: payload.universe,
    generatedAt: payload.generatedAt,
  };
}

export async function GET(request: Request): Promise<Response> {
  const origin = resolveUpstreamOrigin();
  if (!origin) {
    return NextResponse.json(
      { error: "Upstream API origin is not configured." },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const forceRefresh = searchParams.get("refresh") === "1";
  const search = searchParams.get("search")?.trim() ?? "";
  const market = searchParams.get("market")?.trim() ?? "";
  const topic = searchParams.get("topic")?.trim() ?? "";

  const now = Date.now();
  const age = catalogCache.data ? now - catalogCache.storedAt : Number.POSITIVE_INFINITY;

  if (!forceRefresh && catalogCache.data && age < CACHE_FRESH_MS) {
    return NextResponse.json(filterPayload(catalogCache.data, search, market, topic), {
      headers: { "Cache-Control": "public, max-age=120", "X-Stock-Catalog-Cache": "HIT" },
    });
  }

  if (!forceRefresh && catalogCache.data && age < CACHE_STALE_MS) {
    void refreshCache(origin).catch(() => {});
    return NextResponse.json(filterPayload(catalogCache.data, search, market, topic), {
      headers: { "Cache-Control": "public, max-age=60", "X-Stock-Catalog-Cache": "STALE" },
    });
  }

  try {
    const fresh = await refreshCache(origin);
    return NextResponse.json(filterPayload(fresh, search, market, topic), {
      headers: { "Cache-Control": "public, max-age=120", "X-Stock-Catalog-Cache": "MISS" },
    });
  } catch (error) {
    if (catalogCache.data) {
      return NextResponse.json(filterPayload(catalogCache.data, search, market, topic), {
        headers: { "X-Stock-Catalog-Cache": "FALLBACK" },
      });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load stock catalog.",
      },
      { status: 502 },
    );
  }
}
