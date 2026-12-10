import type { components, operations } from "./generated-api";
import { readPublicBrowserData } from "./public-browser-data";

export type StockApiSource = "api" | "synthetic-snapshot" | "unavailable";

type FormalStockRead = components["schemas"]["StockReadModel"];
type FormalStockPage = components["schemas"]["StockReadModelPage"];

export type StockListQuery = NonNullable<
  operations["stocks_api_v2_stocks_get"]["parameters"]["query"]
>;

export type StockEodRead = components["schemas"]["StockEodRead"];
export type StockApiRelation = components["schemas"]["StockTopicRelationRead"];
export type StockHistoryRead = components["schemas"]["HistoricalPriceHistoryResponse"];
export type StockHistoryPoint = components["schemas"]["HistoricalPricePoint"];
export type StockTechnicalPublicationRead = components["schemas"]["StockTechnicalPublicationRead"];

export type StockHistoryResource = {
  source: "api" | "unavailable";
  data: StockHistoryRead | null;
  error: string | null;
  state: "UNAVAILABLE" | "ERROR" | null;
};

export type StockApiMainTopic = {
  name: string;
  grade?: string | null;
  state?: string | null;
  lifecycle?: string | null;
} | null;

export type StockApiItem = Omit<FormalStockRead, "topicRelations" | "historyCoverage" | "mainTopic"> & {
  topicRelations: StockApiRelation[];
  historyCoverage: Record<string, unknown>;
  mainTopic: StockApiMainTopic;
};

/** Presentation-only labels. The API enums remain unchanged. */
export function listingLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase().replace(/[_-]+/g, " ");
  if (normalized.includes("TWSE") || normalized === "TSE" || normalized.includes("LISTED")) return "上市";
  if (normalized.includes("TPEX") || normalized.includes("OTC")) return "上櫃";
  return value;
}

export const STOCK_LIST_MARKETS = ["TPE", "TWO"] as const;

export function marketLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase().replace(/[_-]+/g, " ");
  if (normalized === "TWSE" || normalized === "TSE" || normalized === "TPE") return "上市";
  if (normalized === "TWO" || normalized === "TPEX" || normalized === "OTC") return "上櫃";
  return value;
}

export function topicRoleLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === "PRIMARY") return "主要關聯";
  if (normalized === "SECONDARY") return "次要關聯";
  return value;
}

export type StockApiResource = {
  source: StockApiSource;
  data: StockApiItem[] | null;
  total: number;
  error: string | null;
  universe: Record<string, number>;
};

export function getFormalApiBaseUrl(): string | null {
  const runtime = typeof document !== "undefined"
    ? document.documentElement.dataset.apiBaseUrl?.trim()
    : "";
  const configured = runtime || process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || "";
  return configured ? configured.replace(/\/+$/, "") : null;
}

export function hasFormalApiBaseUrl(): boolean {
  return getFormalApiBaseUrl() !== null;
}

function hydrateEodChange(eod: FormalStockRead["eod"]): FormalStockRead["eod"] {
  if (!eod) return eod;
  const status = (eod.dataStatus ?? "").trim().toUpperCase();
  if (status === "NO_TRADE" || status === "SOURCE_CONFLICT") return eod;
  if (
    typeof eod.close !== "number" ||
    !Number.isFinite(eod.close) ||
    typeof eod.previousClose !== "number" ||
    !Number.isFinite(eod.previousClose) ||
    eod.previousClose <= 0
  ) {
    return eod;
  }
  const change =
    typeof eod.change === "number" && Number.isFinite(eod.change)
      ? eod.change
      : Number((eod.close - eod.previousClose).toFixed(4));
  const changePct =
    typeof eod.changePct === "number" && Number.isFinite(eod.changePct)
      ? eod.changePct
      : Number((((eod.close - eod.previousClose) / eod.previousClose) * 100).toFixed(2));
  if (change === eod.change && changePct === eod.changePct) return eod;
  return { ...eod, change, changePct };
}

function normalizeStock(item: FormalStockRead): StockApiItem {
  const topic = item.mainTopic;
  const eod = hydrateEodChange(item.eod);
  const changePct =
    typeof item.changePct === "number" && Number.isFinite(item.changePct)
      ? item.changePct
      : typeof eod?.changePct === "number" && Number.isFinite(eod.changePct)
        ? eod.changePct
        : null;
  return {
    ...item,
    eod,
    changePct,
    topicRelations: item.topicRelations ?? [],
    historyCoverage: item.historyCoverage ?? {},
    mainTopic: topic && typeof topic.name === "string"
      ? {
          name: topic.name,
          grade: typeof topic.grade === "string" ? topic.grade : null,
          state: typeof topic.state === "string" ? topic.state : null,
          lifecycle: typeof topic.lifecycle === "string" ? topic.lifecycle : null,
        }
      : null,
  };
}

function unavailable(error: string): StockApiResource {
  return { source: "unavailable", data: null, total: 0, error, universe: {} };
}

async function fetchStockPage(
  base: string,
  query: Record<string, string>,
  signal?: AbortSignal,
): Promise<FormalStockPage> {
  const params = new URLSearchParams(query);
  const response = await fetch(`${base}/api/v2/stocks?${params.toString()}`, {
    cache: "no-store",
    signal,
  });
  if (!response.ok) throw new Error(`FastAPI stock list returned HTTP ${response.status}`);
  return await response.json() as FormalStockPage;
}

export async function fetchFormalStocks(
  query: StockListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<StockApiResource> {
  const base = getFormalApiBaseUrl();
  if (!base) {
    return {
      source: "synthetic-snapshot",
      data: null,
      total: 0,
      error: "Formal FastAPI origin is not configured; the page is running in explicit Preview mode.",
      universe: {},
    };
  }

  const params: Record<string, string> = {
    limit: "1000",
    offset: "0",
    sort: query.sort ?? "symbolAsc",
  };
  const normalizedSearch = query.search?.trim();
  if (normalizedSearch) params.search = normalizedSearch;
  if (query.market) params.market = query.market;
  if (query.topic) params.topic = query.topic;
  if (query.updateMode && query.updateMode !== "all") params.updateMode = query.updateMode;

  // Fast path: in browser same-origin proxy mode, use the slim server-cached /api/stock-catalog
  // endpoint (~180 KB vs 1.42 MB raw upstream) with browser SWR cache for near-instant rendering.
  if (typeof window !== "undefined" && base.startsWith("/api/") && !params.updateMode) {
    try {
      const qs = new URLSearchParams();
      if (normalizedSearch) qs.set("search", normalizedSearch);
      if (query.market) qs.set("market", query.market);
      if (query.topic) qs.set("topic", query.topic);
      const queryStr = qs.toString();
      const catalogUrl = queryStr ? `/api/stock-catalog?${queryStr}` : "/api/stock-catalog";
      const page = await readPublicBrowserData<FormalStockPage>({
        key: `stock-api:public:v2:${catalogUrl}`,
        signal: options.signal,
        load: async (loadSignal) => {
          const response = await fetch(catalogUrl, {
            cache: "no-store",
            credentials: "same-origin",
            signal: loadSignal,
          });
          if (!response.ok) throw new Error(`Stock catalog returned HTTP ${response.status}`);
          return (await response.json()) as FormalStockPage;
        },
      });
      const items = (page.items ?? []).map(normalizeStock);
      return {
        source: "api",
        data: items,
        total: typeof page.total === "number" ? page.total : items.length,
        error: null,
        universe: page.universe ?? {},
      };
    } catch {
      if (options.signal?.aborted) return unavailable("Formal stock request was cancelled.");
      // Fall through to canonical /api/v2/stocks endpoint if the slim route is unavailable.
    }
  }

  try {
    const first = await fetchStockPage(base, params, options.signal);
    const items = first.items.map(normalizeStock);
    let offset = items.length;
    while (offset < first.total) {
      const next = await fetchStockPage(base, { ...params, offset: String(offset) }, options.signal);
      if (!next.items.length) break;
      items.push(...next.items.map(normalizeStock));
      offset += next.items.length;
    }
    if (items.length < first.total) {
      return unavailable(`FastAPI stock list returned ${items.length}/${first.total} rows.`);
    }
    return {
      source: "api",
      data: items,
      total: first.total,
      error: null,
      universe: first.universe ?? {},
    };
  } catch (error) {
    if (options.signal?.aborted) return unavailable("Formal stock request was cancelled.");
    return unavailable(error instanceof Error ? error.message : "Formal stock request failed.");
  }
}

export async function fetchFormalStock(
  symbol: string,
): Promise<{ source: StockApiSource; data: StockApiItem | null; error: string | null }> {
  const base = getFormalApiBaseUrl();
  if (!base) {
    return {
      source: "synthetic-snapshot",
      data: null,
      error: "Formal FastAPI origin is not configured; the page is running in explicit Preview mode.",
    };
  }
  try {
    const response = await fetch(`${base}/api/v2/stocks/${encodeURIComponent(symbol)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`FastAPI stock detail returned HTTP ${response.status}`);
    return { source: "api", data: normalizeStock(await response.json() as FormalStockRead), error: null };
  } catch (error) {
    return {
      source: "unavailable",
      data: null,
      error: error instanceof Error ? error.message : "Formal stock detail request failed.",
    };
  }
}

export async function fetchFormalStockHistory(
  symbol: string,
  options: {
    market?: string | null;
    from?: string;
    to?: string;
    limit?: number;
    signal?: AbortSignal;
  } = {},
): Promise<StockHistoryResource> {
  const base = getFormalApiBaseUrl();
  if (!base) {
    return {
      source: "unavailable",
      data: null,
      error: "Formal FastAPI origin is not configured; historical price history is unavailable.",
      state: "UNAVAILABLE",
    };
  }

  const params = new URLSearchParams({
    from: options.from ?? "2000-01-01",
    to: options.to ?? "2100-01-01",
    limit: String(options.limit ?? 200),
  });
  if (options.market) params.set("market", options.market);

  try {
    const response = await fetch(
      `${base}/api/v2/stocks/${encodeURIComponent(symbol)}/price-history?${params.toString()}`,
      { cache: "no-store", signal: options.signal },
    );
    if (!response.ok) throw new Error(`FastAPI stock price history returned HTTP ${response.status}`);
    return {
      source: "api",
      data: await response.json() as StockHistoryRead,
      error: null,
      state: null,
    };
  } catch (error) {
    return {
      source: "unavailable",
      data: null,
      error: error instanceof Error ? error.message : "Formal stock price history request failed.",
      state: "ERROR",
    };
  }
}

export async function fetchFormalStockTechnical(
  symbol: string,
  options: { market?: string | null; signal?: AbortSignal } = {},
): Promise<{ source: "api" | "unavailable"; data: StockTechnicalPublicationRead | null; error: string | null }> {
  const base = getFormalApiBaseUrl();
  if (!base) {
    return {
      source: "unavailable",
      data: null,
      error: "Formal FastAPI origin is not configured; technical evidence is unavailable.",
    };
  }

  const params = new URLSearchParams({ from: "2000-01-01", to: "2100-01-01", limit: "200" });
  if (options.market) params.set("market", options.market);

  try {
    const response = await fetch(
      `${base}/api/v2/stocks/${encodeURIComponent(symbol)}/technical?${params.toString()}`,
      { cache: "no-store", signal: options.signal },
    );
    if (!response.ok) throw new Error(`FastAPI stock technical returned HTTP ${response.status}`);
    return {
      source: "api",
      data: await response.json() as StockTechnicalPublicationRead,
      error: null,
    };
  } catch (error) {
    return {
      source: "unavailable",
      data: null,
      error: error instanceof Error ? error.message : "Formal stock technical request failed.",
    };
  }
}
