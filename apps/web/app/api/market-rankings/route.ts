import { NextResponse } from "next/server";

export type RankingTopicRef = {
  slug: string;
  name: string;
  relationType: string | null;
};

export type TodayRankingRow = {
  code: string;
  name: string;
  market: "TPE" | "TWO" | string;
  tradingDate: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  previousClose: number | null;
  change: number | null;
  changePct: number | null;
  amplitudePct: number | null;
  intradayBodyPct: number | null;
  intradayPositionPct: number | null;
  volumeShares: number | null;
  volumeLots: number | null;
  tradingValue: number | null;
  turnoverRate: number | null;
  volumeRatioPrevious: number | null;
  volumeRatio5: number | null;
  volumeRatio20: number | null;
  ma60: number | null;
  ma60State: "ABOVE" | "BELOW" | "UNKNOWN" | null;
  ma60BiasPct: number | null;
  primaryTopic: RankingTopicRef | null;
  topicCount: number;
  allTopicNames: string[];
  isLimitUp: boolean;
  isLimitDown: boolean;
};

export type TodayRankingsBoardResponse = {
  asOfDate: string | null;
  updatedAt: string | null;
  generatedAt: string;
  totalCovered: number;
  tpeCount: number;
  twoCount: number;
  items: TodayRankingRow[];
  availableTopics: Array<{ slug: string; name: string; stockCount: number }>;
  availability: {
    hasPriceOhlc: boolean;
    hasVolume: boolean;
    hasMa60: boolean;
    hasTradingValue: boolean;
    hasTurnoverRate: boolean;
    hasVolumeRatio: boolean;
    hasInstitutionalFlow: boolean;
  };
};

type UpstreamTopicRelation = {
  topicSlug?: string | null;
  topicName?: string | null;
  relationType?: string | null;
};

type UpstreamStockItem = {
  code?: string | null;
  symbol?: string | null;
  name?: string | null;
  market?: string | null;
  retrievedAt?: string | null;
  ma60State?: string | null;
  eod?: {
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
    retrievedAt?: string | null;
  } | null;
  technicalEvidence?: {
    ma60?: number | null;
  } | null;
  topicRelations?: UpstreamTopicRelation[] | null;
};

type UpstreamStocksPayload = {
  items?: UpstreamStockItem[];
  total?: number;
};

type RankingsCacheStore = {
  data: TodayRankingsBoardResponse | null;
  storedAt: number;
  inFlight: Promise<TodayRankingsBoardResponse> | null;
};

const CACHE_FRESH_MS = 5 * 60_000;
const CACHE_STALE_MS = 30 * 60_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

const globalForRankingsCache = globalThis as typeof globalThis & {
  __tpMarketRankingsCache?: RankingsCacheStore;
};

const rankingsCache: RankingsCacheStore =
  globalForRankingsCache.__tpMarketRankingsCache ??
  (globalForRankingsCache.__tpMarketRankingsCache = {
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

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizeMa60State(raw: string | null | undefined): "ABOVE" | "BELOW" | "UNKNOWN" | null {
  if (raw === "ABOVE" || raw === "BELOW" || raw === "UNKNOWN") return raw;
  return null;
}

async function fetchRankingsSnapshot(origin: string): Promise<TodayRankingsBoardResponse> {
  const url = `${origin}/api/v2/stocks?limit=1000&offset=0`;
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Upstream stocks returned HTTP ${response.status}`);
  }

  const payload = (await response.json()) as UpstreamStocksPayload;
  const rawItems = Array.isArray(payload.items) ? payload.items : [];

  // Determine the latest official trading date by majority/max date.
  const dateCounts = new Map<string, number>();
  for (const item of rawItems) {
    const d = item.eod?.tradingDate;
    if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
      dateCounts.set(d, (dateCounts.get(d) ?? 0) + 1);
    }
  }
  const latestDate =
    [...dateCounts.keys()].sort((a, b) => b.localeCompare(a))[0] ?? null;

  let latestUpdatedAt: string | null = null;
  let tpeCount = 0;
  let twoCount = 0;
  let hasPriceOhlc = false;
  let hasVolume = false;
  let hasMa60 = false;
  let hasTradingValue = false;

  const topicCounter = new Map<string, { slug: string; name: string; stockCount: number }>();
  const rows: TodayRankingRow[] = [];

  for (const item of rawItems) {
    const code = (item.code ?? item.symbol ?? "").trim();
    const name = (item.name ?? "").trim();
    const market = (item.market ?? "").trim();
    const eod = item.eod;
    if (!code || !eod || !latestDate || eod.tradingDate !== latestDate) continue;

    const open = finiteNumber(eod.open);
    const high = finiteNumber(eod.high);
    const low = finiteNumber(eod.low);
    const close = finiteNumber(eod.close);
    const previousClose = finiteNumber(eod.previousClose);
    const volumeShares = finiteNumber(eod.volume);
    const turnover = finiteNumber(eod.turnover);

    // Require at least a valid close price to appear in EOD rankings.
    if (close === null) continue;

    const retrieved = eod.retrievedAt ?? item.retrievedAt ?? null;
    if (typeof retrieved === "string" && (!latestUpdatedAt || retrieved > latestUpdatedAt)) {
      latestUpdatedAt = retrieved;
    }

    const change =
      finiteNumber(eod.change) ??
      (previousClose !== null ? round(close - previousClose, 2) : null);

    const changePct =
      finiteNumber(eod.changePct) ??
      (previousClose !== null && previousClose > 0
        ? round(((close - previousClose) / previousClose) * 100, 2)
        : null);

    const amplitudePct =
      high !== null && low !== null && previousClose !== null && previousClose > 0
        ? round(((high - low) / previousClose) * 100, 2)
        : null;

    const intradayBodyPct =
      open !== null && open > 0 ? round(((close - open) / open) * 100, 2) : null;

    const intradayPositionPct =
      high !== null && low !== null
        ? high > low
          ? round(Math.max(0, Math.min(100, ((close - low) / (high - low)) * 100)), 1)
          : close >= high
            ? 100
            : 0
        : null;

    const volumeLots =
      volumeShares !== null ? Math.round(volumeShares / 1000) : null;

    const ma60 = finiteNumber(item.technicalEvidence?.ma60);
    const ma60State = normalizeMa60State(item.ma60State);
    const ma60BiasPct =
      ma60 !== null && ma60 > 0 ? round(((close - ma60) / ma60) * 100, 2) : null;

    if (open !== null && high !== null && low !== null) hasPriceOhlc = true;
    if (volumeShares !== null && volumeShares > 0) hasVolume = true;
    if (ma60 !== null) hasMa60 = true;
    if (turnover !== null) hasTradingValue = true;

    const relations = Array.isArray(item.topicRelations)
      ? item.topicRelations.filter(
          (r): r is { topicSlug: string; topicName: string; relationType?: string | null } =>
            typeof r?.topicSlug === "string" &&
            r.topicSlug.length > 0 &&
            typeof r?.topicName === "string" &&
            r.topicName.length > 0,
        )
      : [];

    const primaryRel =
      relations.find((r) => r.relationType === "PRIMARY") ?? relations[0] ?? null;

    const primaryTopic: RankingTopicRef | null = primaryRel
      ? {
          slug: primaryRel.topicSlug,
          name: primaryRel.topicName,
          relationType: primaryRel.relationType ?? null,
        }
      : null;

    const seenTopics = new Set<string>();
    const allTopicNames: string[] = [];
    for (const rel of relations) {
      if (seenTopics.has(rel.topicSlug)) continue;
      seenTopics.add(rel.topicSlug);
      allTopicNames.push(rel.topicName);
      const existing = topicCounter.get(rel.topicSlug);
      if (existing) {
        existing.stockCount += 1;
      } else {
        topicCounter.set(rel.topicSlug, {
          slug: rel.topicSlug,
          name: rel.topicName,
          stockCount: 1,
        });
      }
    }

    if (market === "TPE") tpeCount += 1;
    if (market === "TWO") twoCount += 1;

    rows.push({
      code,
      name: name || code,
      market: market || "TPE",
      tradingDate: latestDate,
      open,
      high,
      low,
      close,
      previousClose,
      change,
      changePct,
      amplitudePct,
      intradayBodyPct,
      intradayPositionPct,
      volumeShares,
      volumeLots,
      tradingValue: turnover,
      turnoverRate: null,
      volumeRatioPrevious: null,
      volumeRatio5: null,
      volumeRatio20: null,
      ma60: ma60 !== null ? round(ma60, 2) : null,
      ma60State,
      ma60BiasPct,
      primaryTopic,
      topicCount: seenTopics.size,
      allTopicNames,
      isLimitUp: changePct !== null && changePct >= 9.5,
      isLimitDown: changePct !== null && changePct <= -9.5,
    });
  }

  const availableTopics = [...topicCounter.values()].sort(
    (a, b) => b.stockCount - a.stockCount || a.name.localeCompare(b.name, "zh-Hant"),
  );

  return {
    asOfDate: latestDate,
    updatedAt: latestUpdatedAt,
    generatedAt: new Date().toISOString(),
    totalCovered: rows.length,
    tpeCount,
    twoCount,
    items: rows,
    availableTopics,
    availability: {
      hasPriceOhlc,
      hasVolume,
      hasMa60,
      hasTradingValue,
      hasTurnoverRate: false,
      hasVolumeRatio: false,
      hasInstitutionalFlow: false,
    },
  };
}

function getOrRefreshRankings(origin: string): Promise<TodayRankingsBoardResponse> {
  if (!rankingsCache.inFlight) {
    rankingsCache.inFlight = fetchRankingsSnapshot(origin)
      .then((fresh) => {
        rankingsCache.data = fresh;
        rankingsCache.storedAt = Date.now();
        return fresh;
      })
      .finally(() => {
        rankingsCache.inFlight = null;
      });
  }
  return rankingsCache.inFlight;
}

export async function GET(): Promise<Response> {
  const origin = resolveUpstreamOrigin();
  if (!origin) {
    return NextResponse.json(
      { error: "Upstream API origin is not configured." },
      { status: 503 },
    );
  }

  const now = Date.now();
  const age = rankingsCache.data ? now - rankingsCache.storedAt : Number.POSITIVE_INFINITY;

  if (rankingsCache.data && age < CACHE_FRESH_MS) {
    return NextResponse.json(rankingsCache.data, {
      headers: { "Cache-Control": "public, max-age=120", "X-Rankings-Cache": "HIT" },
    });
  }

  if (rankingsCache.data && age < CACHE_STALE_MS) {
    void getOrRefreshRankings(origin).catch(() => {});
    return NextResponse.json(rankingsCache.data, {
      headers: { "Cache-Control": "public, max-age=60", "X-Rankings-Cache": "STALE" },
    });
  }

  try {
    const fresh = await getOrRefreshRankings(origin);
    return NextResponse.json(fresh, {
      headers: { "Cache-Control": "public, max-age=120", "X-Rankings-Cache": "MISS" },
    });
  } catch (error) {
    if (rankingsCache.data) {
      return NextResponse.json(rankingsCache.data, {
        headers: { "X-Rankings-Cache": "FALLBACK" },
      });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load market rankings.",
      },
      { status: 502 },
    );
  }
}
