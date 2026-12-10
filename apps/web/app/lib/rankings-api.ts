import { getFormalApiBaseUrl } from "./stock-api";
import type { TodayRankingsBoardResponse, TodayRankingRow } from "../api/market-rankings/route";

export type { TodayRankingsBoardResponse, TodayRankingRow };

/**
 * The current Production API does not publish /api/v2/rankings yet. Keep the
 * Preview-only response shape local so the frontend build cannot imply that
 * the generated Production contract already contains this endpoint.
 */
export type MarketRankingItem = {
  rank: number;
  code: string;
  name: string | null;
  market: string;
  marketName: string | null;
  close: number | null;
  previousClose: number | null;
  change: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  volumeUnit: string | null;
  volumeScale: number | null;
  tradingValue: number | null;
  tradingValueCurrency: string | null;
  tradingValueScale: number | null;
  amplitude: number | null;
  turnoverRate: number | null;
  volumeRatioPrevious: number | null;
  volumeRatio5: number | null;
  volumeRatio20: number | null;
};

export type MarketRankingResponse = {
  asOfDate: string | null;
  updatedAt: string | null;
  market: MarketRankingScope;
  category: string;
  categoryLabel: string;
  volumeRatioBasis: string | null;
  items: MarketRankingItem[];
  total: number;
  limit: number;
  offset: number;
  eligibleCount: number;
  participatingCount: number;
  dataStatus: "AVAILABLE" | "EMPTY" | "UNAVAILABLE";
  availabilityReason: string | null;
  coverageNote: string;
};

export type MarketRankingCategory =
  | "GAINERS"
  | "LOSERS"
  | "VOLUME"
  | "AMPLITUDE"
  | "INTRADAY_SURGE"
  | "LIMIT_UP"
  | "MA60_STRONG"
  | "HIGH_PRICE"
  | "VALUE"
  | "TURNOVER_RATE"
  | "VOLUME_RATIO";

export type MarketRankingScope = "ALL" | "TPE" | "TWO";
export type VolumeRatioBasis = "PREVIOUS" | "FIVE" | "TWENTY";

export type MarketRankingRequest = {
  market: MarketRankingScope;
  category: MarketRankingCategory;
  volumeRatioBasis: VolumeRatioBasis;
  limit: number;
  offset: number;
  date?: string | null;
};

export type MarketRankingResource = {
  source: "api" | "unavailable";
  data: MarketRankingResponse | null;
  error: string | null;
};

export type TodayRankingsResource = {
  source: "api" | "unavailable";
  data: TodayRankingsBoardResponse | null;
  error: string | null;
};

export async function fetchMarketRankings(
  query: MarketRankingRequest,
  options: { signal?: AbortSignal } = {},
): Promise<MarketRankingResource> {
  const base = getFormalApiBaseUrl();
  if (!base) {
    return {
      source: "unavailable",
      data: null,
      error: "Formal FastAPI origin is not configured; this page remains in explicit Preview mode.",
    };
  }

  const params = new URLSearchParams({
    market: query.market,
    category: query.category,
    volumeRatioBasis: query.volumeRatioBasis,
    limit: String(query.limit),
    offset: String(query.offset),
  });
  if (query.date) params.set("date", query.date);

  try {
    const response = await fetch(`${base}/api/v2/rankings?${params.toString()}`, {
      cache: "no-store",
      signal: options.signal,
    });
    if (!response.ok) throw new Error(`FastAPI rankings returned HTTP ${response.status}`);
    return { source: "api", data: (await response.json()) as MarketRankingResponse, error: null };
  } catch (error) {
    if (options.signal?.aborted) {
      return { source: "unavailable", data: null, error: "Ranking request was cancelled." };
    }
    return {
      source: "unavailable",
      data: null,
      error: error instanceof Error ? error.message : "Formal ranking request failed.",
    };
  }
}

export async function fetchTodayRankingsBoard(
  options: { signal?: AbortSignal } = {},
): Promise<TodayRankingsResource> {
  try {
    const response = await fetch("/api/market-rankings", {
      cache: "no-store",
      signal: options.signal,
    });
    if (!response.ok) {
      throw new Error(`今日排行資料暫時無法取得（HTTP ${response.status}）`);
    }
    const data = (await response.json()) as TodayRankingsBoardResponse;
    return { source: "api", data, error: null };
  } catch (error) {
    if (options.signal?.aborted) {
      return { source: "unavailable", data: null, error: null };
    }
    return {
      source: "unavailable",
      data: null,
      error: error instanceof Error ? error.message : "無法連線至排行資料服務。",
    };
  }
}
