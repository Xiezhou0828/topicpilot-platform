import type { StockHistoryPoint, StockHistoryResource, fetchFormalStockHistory } from "./stock-api";

export type StockOverviewHistory = {
  items: StockHistoryPoint[];
  availabilityReason: string | null;
};

type WindowResult =
  | { source: "api"; data: StockOverviewHistory }
  | { source: "unavailable"; state: "UNAVAILABLE" | "ERROR"; error: string | null };

const DAY_MS = 86_400_000;
const LIMIT = 200;

function dateText(value: number): string {
  return new Date(value).toISOString().slice(0, 10);
}

/** The formal endpoint limits ascending observations, not dates or newest rows.
 * Split a year into adjacent windows to preserve the latest session and the 1Y chart.
 * A capped window can split once more, bounding the whole read to six requests.
 */
export async function readStockOverviewHistory(
  fetchHistory: typeof fetchFormalStockHistory,
  symbol: string,
  market: string | null,
  signal: AbortSignal,
  today = new Date(),
): Promise<WindowResult> {
  const end = Date.parse(dateText(today.getTime()));
  const from = new Date(end);
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  const start = from.getTime();
  const midpoint = (left: number, right: number) => left + Math.floor((right - left) / DAY_MS / 2) * DAY_MS;

  async function readWindow(left: number, right: number, allowSplit: boolean): Promise<StockHistoryResource[]> {
    const result = await fetchHistory(symbol, { market, from: dateText(left), to: dateText(right), limit: LIMIT, signal });
    if (!result.data?.hasMore || !allowSplit || left === right || signal.aborted) return [result];
    const middle = midpoint(left, right);
    const halves = await Promise.all([readWindow(left, middle, false), readWindow(middle + DAY_MS, right, false)]);
    return halves.flat();
  }

  const middle = midpoint(start, end);
  const results = (await Promise.all([readWindow(start, middle, true), readWindow(middle + DAY_MS, end, true)])).flat();
  const unavailable = results.find((result) => result.source !== "api" || !result.data);
  if (unavailable) return { source: "unavailable", state: unavailable.state ?? "ERROR", error: unavailable.error };
  if (results.some((result) => result.data?.hasMore)) {
    return { source: "unavailable", state: "ERROR", error: "正式歷史行情仍超出單段筆數上限，無法完整顯示。" };
  }
  const items = results.flatMap((result) => result.data?.items ?? []);
  const availabilityReason = items.length ? null : results.at(-1)?.data?.availabilityReason ?? null;
  return { source: "api", data: { items, availabilityReason } };
}