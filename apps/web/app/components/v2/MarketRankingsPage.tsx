"use client";

import Link from "next/link";
import { ArrowDown, ArrowUp, RefreshCw, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell, PageContainer } from "./V2Foundation";
import {
  fetchTodayRankingsBoard,
  type MarketRankingCategory,
  type MarketRankingScope,
  type TodayRankingRow,
  type TodayRankingsResource,
} from "../../lib/rankings-api";
import "./market-rankings-polish.css";

type SortKey =
  | "changePct"
  | "change"
  | "close"
  | "volumeLots"
  | "amplitudePct"
  | "intradayBodyPct"
  | "ma60BiasPct";

type SortDirection = "desc" | "asc";

type BoardConfig = {
  value: MarketRankingCategory;
  label: string;
  description: string;
  defaultSortKey: SortKey;
  defaultDirection: SortDirection;
};

type RankedRow = {
  boardRank: number;
  row: TodayRankingRow;
};

const LIVE_BOARDS: BoardConfig[] = [
  {
    value: "GAINERS",
    label: "漲幅排行",
    description: "依當日上漲個股之收盤漲跌幅由高至低排序，漲停標的於收盤價以紅底白字標示。",
    defaultSortKey: "changePct",
    defaultDirection: "desc",
  },
  {
    value: "LOSERS",
    label: "跌幅排行",
    description: "依當日下跌個股之收盤漲跌幅由低至高排序，快速掌握盤面回檔與轉弱壓力。",
    defaultSortKey: "changePct",
    defaultDirection: "asc",
  },
  {
    value: "VOLUME",
    label: "成交量排行",
    description: "依當日成交張數由高至低排序，觀察市場資金與交投最集中的焦點個股。",
    defaultSortKey: "volumeLots",
    defaultDirection: "desc",
  },
  {
    value: "AMPLITUDE",
    label: "振幅排行",
    description: "依（最高價 − 最低價）÷ 昨收計算當日震盪幅度，鎖定盤中多空交戰焦點。",
    defaultSortKey: "amplitudePct",
    defaultDirection: "desc",
  },
  {
    value: "INTRADAY_SURGE",
    label: "開低走高",
    description: "篩選當日收紅K之個股，依收盤相對開盤漲幅由高至低排序，找出盤中買盤拉抬標的。",
    defaultSortKey: "intradayBodyPct",
    defaultDirection: "desc",
  },
  {
    value: "LIMIT_UP",
    label: "漲停強勢",
    description: "聚焦當日漲幅達 9.5% 以上之漲停強勢股，預設依成交張數由高至低排序。",
    defaultSortKey: "volumeLots",
    defaultDirection: "desc",
  },
  {
    value: "MA60_STRONG",
    label: "季線強勢",
    description: "篩選收盤價站上 60 日均線之多頭標的，依季線正乖離率由高至低排序。",
    defaultSortKey: "ma60BiasPct",
    defaultDirection: "desc",
  },
  {
    value: "HIGH_PRICE",
    label: "高價股",
    description: "依當日收盤價由高至低排序，追蹤台股千金股與高價指標股表現。",
    defaultSortKey: "close",
    defaultDirection: "desc",
  },
];

const SCOPES: Array<{ value: MarketRankingScope; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "TPE", label: "上市" },
  { value: "TWO", label: "上櫃" },
];

const ROW_LIMITS: Array<{ value: number; label: string }> = [
  { value: 50, label: "前 50" },
  { value: 100, label: "前 100" },
  { value: 0, label: "全部" },
];

function fmtPrice(value: number | null): string {
  if (value === null) return "—";
  if (value >= 1000) return value.toLocaleString("zh-TW", { minimumFractionDigits: 0, maximumFractionDigits: 1 });
  return value.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtSigned(value: number | null, digits = 2): string {
  if (value === null) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${value.toLocaleString("zh-TW", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtSignedPct(value: number | null): string {
  if (value === null) return "—";
  const prefix = value > 0 ? "+" : "";
  return `${prefix}${value.toFixed(2)}%`;
}

function fmtPct(value: number | null): string {
  if (value === null) return "—";
  return `${value.toFixed(2)}%`;
}

function fmtLots(lots: number | null, shares: number | null): string {
  if (lots === null) return "—";
  if (lots === 0 && shares !== null && shares > 0) return "<1";
  return lots.toLocaleString("zh-TW");
}

function toneClass(value: number | null): "tp-rk-up" | "tp-rk-down" | "tp-rk-flat" {
  if (value === null || value === 0) return "tp-rk-flat";
  return value > 0 ? "tp-rk-up" : "tp-rk-down";
}

function getMetricValue(row: TodayRankingRow, key: SortKey): number | null {
  switch (key) {
    case "changePct":
      return row.changePct;
    case "change":
      return row.change;
    case "close":
      return row.close;
    case "volumeLots":
      return row.volumeLots;
    case "amplitudePct":
      return row.amplitudePct;
    case "intradayBodyPct":
      return row.intradayBodyPct;
    case "ma60BiasPct":
      return row.ma60BiasPct;
  }
}

function matchesBoardMembership(row: TodayRankingRow, board: MarketRankingCategory): boolean {
  switch (board) {
    case "GAINERS":
      return row.changePct !== null && row.changePct > 0;
    case "LOSERS":
      return row.changePct !== null && row.changePct < 0;
    case "INTRADAY_SURGE":
      return row.intradayBodyPct !== null && row.intradayBodyPct > 0;
    case "LIMIT_UP":
      return row.isLimitUp;
    case "MA60_STRONG":
      return row.ma60State === "ABOVE";
    default:
      return true;
  }
}

function DailyCandleSvg({ row }: { row: TodayRankingRow }) {
  const { open, high, low, close, previousClose } = row;
  if (
    open === null ||
    high === null ||
    low === null ||
    close === null ||
    previousClose === null ||
    previousClose <= 0
  ) {
    return <span className="tp-rk-flat">—</span>;
  }

  // Scale within Taiwan ±10% daily band centered on previousClose (expands only if price exceeds ±10%)
  const highDelta = (high - previousClose) / previousClose;
  const lowDelta = (low - previousClose) / previousClose;
  const maxSpan = Math.max(0.1, Math.abs(highDelta), Math.abs(lowDelta));

  const height = 34;
  const padY = 3;
  const usable = height - padY * 2;
  const toY = (price: number) => {
    const pct = (price - previousClose) / previousClose;
    const norm = (maxSpan - pct) / (2 * maxSpan);
    return padY + Math.max(0, Math.min(1, norm)) * usable;
  };

  const yHigh = toY(high);
  const yLow = toY(low);
  const yOpen = toY(open);
  const yClose = toY(close);
  const yPrev = height / 2;

  const isFlatBody = close === open;
  const color =
    close > open
      ? "#d0322a"
      : close < open
        ? "#1d7f63"
        : "#26221e";

  const bodyTop = Math.min(yOpen, yClose);
  const bodyHeight = Math.max(2, Math.abs(yClose - yOpen));

  const tooltip = `昨收 ${fmtPrice(previousClose)}｜開 ${fmtPrice(open)} · 高 ${fmtPrice(high)} · 低 ${fmtPrice(low)} · 收 ${fmtPrice(close)}`;

  return (
    <svg
      className="tp-rk-candle-svg"
      width="24"
      height={height}
      viewBox={`0 0 24 ${height}`}
      role="img"
      aria-label={tooltip}
    >
      <title>{tooltip}</title>
      <line
        x1="2"
        x2="22"
        y1={yPrev}
        y2={yPrev}
        stroke="#cbc2b6"
        strokeWidth="1"
        strokeDasharray="2 2"
      />
      {high > low && (
        <line
          x1="12"
          x2="12"
          y1={yHigh}
          y2={yLow}
          stroke={color}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
      {isFlatBody ? (
        <line
          x1="7"
          x2="17"
          y1={yClose}
          y2={yClose}
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      ) : (
        <rect
          x="8"
          y={bodyTop}
          width="8"
          height={bodyHeight}
          rx="1"
          fill={color}
        />
      )}
    </svg>
  );
}

export default function MarketRankingsPage() {
  const [resource, setResource] = useState<TodayRankingsResource | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [category, setCategory] = useState<MarketRankingCategory>("GAINERS");
  const [market, setMarket] = useState<MarketRankingScope>("ALL");
  const [topicFilter, setTopicFilter] = useState<string>("ALL");
  const [onlyAboveMa60, setOnlyAboveMa60] = useState<boolean>(false);
  const [query, setQuery] = useState<string>("");
  const [rowLimit, setRowLimit] = useState<number>(100);

  // 3-state sort: null (default board order, no column highlight) -> desc -> asc -> null
  const [customSort, setCustomSort] = useState<{
    board: MarketRankingCategory;
    key: SortKey;
    direction: SortDirection;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchTodayRankingsBoard({ signal: controller.signal }).then((next) => {
      if (!controller.signal.aborted) {
        setResource(next);
      }
    });
    return () => controller.abort();
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void fetchTodayRankingsBoard().then((next) => {
      setResource(next);
      setRefreshing(false);
    });
  }, []);

  const data = resource?.source === "api" ? resource.data : null;
  const loading = resource === null;
  const unavailable = !loading && resource?.source === "unavailable";

  const activeBoard =
    LIVE_BOARDS.find((b) => b.value === category) ?? LIVE_BOARDS[0];

  const activeCustomSort =
    customSort && customSort.board === category ? customSort : null;

  const handleSelectBoard = useCallback((next: MarketRankingCategory) => {
    setCategory(next);
    setCustomSort(null);
  }, []);

  const handleHeaderSort = useCallback(
    (key: SortKey) => {
      setCustomSort((prev) => {
        if (prev && prev.board === category && prev.key === key) {
          if (prev.direction === "desc") {
            return { board: category, key, direction: "asc" };
          }
          // 3rd click: back to default board order (no active column highlight)
          return null;
        }
        // 1st click: start with descending
        return { board: category, key, direction: "desc" };
      });
    },
    [category],
  );

  // Scope-filtered universe for KPI pulse summary
  const scopedItems = useMemo(() => {
    if (!data) return [];
    if (market === "ALL") return data.items;
    return data.items.filter((row) => row.market === market);
  }, [data, market]);

  const limitUpCount = useMemo(() => {
    let count = 0;
    for (const row of scopedItems) {
      if (row.isLimitUp) count += 1;
    }
    return count;
  }, [scopedItems]);

  // Stage 1: Filter eligible stocks for the active board, sort by canonical board metric, and lock the Top-N slice.
  const { totalBoardMatches, lockedBoardRows } = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();

    const eligible = scopedItems.filter((row) => {
      if (!matchesBoardMembership(row, category)) return false;
      if (onlyAboveMa60 && row.ma60State !== "ABOVE") return false;

      if (topicFilter !== "ALL") {
        const matchesTopic =
          row.primaryTopic?.slug === topicFilter ||
          row.allTopicNames.some((n) => n === topicFilter);
        if (!matchesTopic) return false;
      }

      if (normalizedQuery) {
        const hay = `${row.code} ${row.name} ${row.allTopicNames.join(" ")}`.toLowerCase();
        if (!hay.includes(normalizedQuery)) return false;
      }

      return getMetricValue(row, activeBoard.defaultSortKey) !== null;
    });

    eligible.sort((a, b) => {
      const av = getMetricValue(a, activeBoard.defaultSortKey);
      const bv = getMetricValue(b, activeBoard.defaultSortKey);
      if (av === null && bv === null) return a.code.localeCompare(b.code);
      if (av === null) return 1;
      if (bv === null) return -1;
      const diff =
        activeBoard.defaultDirection === "desc" ? bv - av : av - bv;
      if (diff !== 0) return diff;
      return (b.volumeLots ?? 0) - (a.volumeLots ?? 0) || a.code.localeCompare(b.code);
    });

    const sliced = rowLimit > 0 ? eligible.slice(0, rowLimit) : eligible;
    const ranked: RankedRow[] = sliced.map((row, idx) => ({
      boardRank: idx + 1,
      row,
    }));

    return {
      totalBoardMatches: eligible.length,
      lockedBoardRows: ranked,
    };
  }, [
    activeBoard.defaultDirection,
    activeBoard.defaultSortKey,
    category,
    onlyAboveMa60,
    query,
    rowLimit,
    scopedItems,
    topicFilter,
  ]);

  // Stage 2: Re-sort ONLY within the locked Top-N board rows when user explicitly clicks a column header.
  const displayedRows = useMemo(() => {
    if (!activeCustomSort) return lockedBoardRows;
    const { key, direction } = activeCustomSort;
    return [...lockedBoardRows].sort((a, b) => {
      const av = getMetricValue(a.row, key);
      const bv = getMetricValue(b.row, key);
      if (av === null && bv === null) return a.boardRank - b.boardRank;
      if (av === null) return 1;
      if (bv === null) return -1;
      const diff = direction === "desc" ? bv - av : av - bv;
      if (diff !== 0) return diff;
      return a.boardRank - b.boardRank;
    });
  }, [activeCustomSort, lockedBoardRows]);

  const hasActiveFilters =
    market !== "ALL" || topicFilter !== "ALL" || onlyAboveMa60 || query.trim().length > 0;

  const resetFilters = useCallback(() => {
    setMarket("ALL");
    setTopicFilter("ALL");
    setOnlyAboveMa60(false);
    setQuery("");
  }, []);

  const renderSortIcon = (key: SortKey) => {
    if (!activeCustomSort || activeCustomSort.key !== key) return null;
    return activeCustomSort.direction === "desc" ? (
      <ArrowDown size={13} aria-hidden="true" />
    ) : (
      <ArrowUp size={13} aria-hidden="true" />
    );
  };

  const isSortedCol = (key: SortKey) =>
    activeCustomSort !== null && activeCustomSort.key === key;

  return (
    <AppShell currentPath="/rankings">
      <PageContainer className="tp-rk-page" title="" hideHeader>
        {/* Top Ranking Tabs + Compact Date & Refresh */}
        <nav className="tp-rk-tabs-shell" aria-label="排行分類">
          <div className="tp-rk-tabs-row" role="tablist">
            {LIVE_BOARDS.map((board) => {
              const active = category === board.value;
              return (
                <button
                  key={board.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`tp-rk-tab ${active ? "is-active" : ""}`}
                  onClick={() => handleSelectBoard(board.value)}
                >
                  <span>{board.label}</span>
                  {board.value === "LIMIT_UP" && data && (
                    <span className="tp-rk-tab-count">{limitUpCount}</span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="tp-rk-tabs-meta">
            <span className="tp-rk-meta-date">
              {data?.asOfDate ? `${data.asOfDate} 收盤` : "盤後資料"}
            </span>
            <button
              type="button"
              className="tp-rk-refresh-btn"
              onClick={handleRefresh}
              disabled={refreshing || loading}
            >
              <RefreshCw
                size={13}
                className={refreshing ? "tp-rk-spin" : ""}
                aria-hidden="true"
              />
              <span>{refreshing ? "更新中" : "重新整理"}</span>
            </button>
          </div>
        </nav>

        {/* Filter & Search Toolbar */}
        <div className="tp-rk-toolbar">
          <div className="tp-rk-filters-left">
            <div className="tp-rk-segmented" role="group" aria-label="市場篩選">
              {SCOPES.map((scope) => (
                <button
                  key={scope.value}
                  type="button"
                  className={market === scope.value ? "is-active" : ""}
                  aria-pressed={market === scope.value}
                  onClick={() => setMarket(scope.value)}
                >
                  {scope.label}
                </button>
              ))}
            </div>

            <select
              aria-label="依題材篩選"
              className="tp-rk-select"
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
            >
              <option value="ALL">全部題材</option>
              {(data?.availableTopics ?? []).map((topic) => (
                <option key={topic.slug} value={topic.slug}>
                  {topic.name}（{topic.stockCount}）
                </option>
              ))}
            </select>

            <button
              type="button"
              className={`tp-rk-toggle-btn ${
                onlyAboveMa60 || category === "MA60_STRONG" ? "is-active" : ""
              }`}
              aria-pressed={onlyAboveMa60 || category === "MA60_STRONG"}
              disabled={category === "MA60_STRONG"}
              onClick={() => setOnlyAboveMa60((v) => !v)}
            >
              僅看站上季線
            </button>
          </div>

          <div className="tp-rk-filters-right">
            <div className="tp-rk-search-box">
              <Search size={14} className="tp-rk-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="tp-rk-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜尋股號、股名或題材..."
                aria-label="搜尋股號、股名或題材"
              />
              {query && (
                <button
                  type="button"
                  className="tp-rk-search-clear"
                  aria-label="清除搜尋"
                  onClick={() => setQuery("")}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="tp-rk-segmented" role="group" aria-label="顯示筆數">
              {ROW_LIMITS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={rowLimit === opt.value ? "is-active" : ""}
                  aria-pressed={rowLimit === opt.value}
                  onClick={() => setRowLimit(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="tp-rk-board-caption">
          <span>{activeBoard.description}</span>
          <div className="tp-rk-caption-actions">
            {activeCustomSort && (
              <button
                type="button"
                className="tp-rk-reset-link"
                onClick={() => setCustomSort(null)}
              >
                恢復預設排序
              </button>
            )}
            {hasActiveFilters && (
              <button type="button" className="tp-rk-reset-link" onClick={resetFilters}>
                重設篩選條件
              </button>
            )}
          </div>
        </div>

        {/* Content Body */}
        {loading && (
          <div className="tp-rk-table-shell" aria-label="載入今日排行">
            {Array.from({ length: 10 }).map((_, i) => (
              <div key={i} className="tp-rk-skeleton-row">
                {Array.from({ length: 10 }).map((__, j) => (
                  <div key={j} className="tp-rk-skel-bar" />
                ))}
              </div>
            ))}
          </div>
        )}

        {!loading && unavailable && (
          <div className="tp-rk-state-panel">
            <h2>今日排行資料暫時無法取得</h2>
            <p>{resource?.error ?? "請稍後重新整理，確認最新收盤行情是否完成同步。"}</p>
            <div className="tp-rk-state-actions">
              <button type="button" className="tp-rk-btn-primary" onClick={handleRefresh}>
                重新載入
              </button>
            </div>
          </div>
        )}

        {!loading && !unavailable && displayedRows.length === 0 && (
          <div className="tp-rk-state-panel">
            <h2>沒有符合條件的排行個股</h2>
            <p>請嘗試放寬市場、題材、季線條件或清除搜尋關鍵字。</p>
            {hasActiveFilters && (
              <div className="tp-rk-state-actions">
                <button type="button" className="tp-rk-btn-primary" onClick={resetFilters}>
                  重設所有篩選
                </button>
              </div>
            )}
          </div>
        )}

        {!loading && !unavailable && displayedRows.length > 0 && (
          <>
            <section className="tp-rk-table-shell" aria-label={activeBoard.label}>
              <div className="tp-rk-table-scroll">
                <table className="tp-rk-table">
                  <caption className="tp-sr-only">{activeBoard.label}</caption>
                  <thead>
                    <tr>
                      <th className="tp-rk-center" style={{ width: 54 }}>
                        排名
                      </th>
                      <th style={{ minWidth: 184 }}>股票</th>
                      <th style={{ minWidth: 150 }}>所屬題材</th>
                      <th
                        className={`tp-rk-num ${isSortedCol("close") ? "is-sorted-col" : ""}`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("close")}
                        >
                          <span>收盤</span>
                          {renderSortIcon("close")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-num ${isSortedCol("change") ? "is-sorted-col" : ""}`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("change")}
                        >
                          <span>漲跌</span>
                          {renderSortIcon("change")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-num ${isSortedCol("changePct") ? "is-sorted-col" : ""}`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("changePct")}
                        >
                          <span>漲跌幅</span>
                          {renderSortIcon("changePct")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-center ${
                          isSortedCol("intradayBodyPct") ? "is-sorted-col" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("intradayBodyPct")}
                        >
                          <span>當日K棒</span>
                          {renderSortIcon("intradayBodyPct")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-num ${
                          isSortedCol("amplitudePct") ? "is-sorted-col" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("amplitudePct")}
                        >
                          <span>振幅</span>
                          {renderSortIcon("amplitudePct")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-num ${
                          isSortedCol("volumeLots") ? "is-sorted-col" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("volumeLots")}
                        >
                          <span>成交量 (張)</span>
                          {renderSortIcon("volumeLots")}
                        </button>
                      </th>
                      <th
                        className={`tp-rk-num ${
                          isSortedCol("ma60BiasPct") ? "is-sorted-col" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="tp-rk-sort-btn"
                          onClick={() => handleHeaderSort("ma60BiasPct")}
                        >
                          <span>季線乖離</span>
                          {renderSortIcon("ma60BiasPct")}
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedRows.map(({ boardRank, row }) => {
                      const pctTone = toneClass(row.changePct);
                      const biasTone = toneClass(row.ma60BiasPct);

                      return (
                        <tr key={`${row.market}-${row.code}`}>
                          <td
                            className={`tp-rk-center tp-rk-rank ${boardRank <= 3 ? "is-top3" : ""}`}
                          >
                            {boardRank}
                          </td>
                          <td>
                            <Link
                              href={`/stocks/${encodeURIComponent(row.code)}`}
                              className="tp-rk-stock-link"
                            >
                              <span className="tp-rk-stock-code">{row.code}</span>
                              <span className="tp-rk-stock-name">{row.name}</span>
                              <span
                                className={`tp-rk-mkt-tag ${
                                  row.market === "TWO" ? "is-two" : ""
                                }`}
                              >
                                {row.market === "TWO" ? "上櫃" : "上市"}
                              </span>
                            </Link>
                          </td>
                          <td>
                            {row.primaryTopic ? (
                              <div className="tp-rk-topic-wrap">
                                <Link
                                  href={`/topics/${encodeURIComponent(row.primaryTopic.slug)}`}
                                  className="tp-rk-topic-link"
                                  title={row.allTopicNames.join("、")}
                                >
                                  {row.primaryTopic.name}
                                </Link>
                                {row.topicCount > 1 && (
                                  <span
                                    className="tp-rk-topic-more"
                                    title={row.allTopicNames.join("、")}
                                  >
                                    +{row.topicCount - 1}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="tp-rk-flat">—</span>
                            )}
                          </td>
                          <td
                            className={`tp-rk-num tp-rk-price ${pctTone} ${
                              isSortedCol("close") ? "is-sorted-col" : ""
                            }`}
                          >
                            {row.isLimitUp ? (
                              <span className="tp-rk-limit-price is-up">
                                {fmtPrice(row.close)}
                              </span>
                            ) : row.isLimitDown ? (
                              <span className="tp-rk-limit-price is-down">
                                {fmtPrice(row.close)}
                              </span>
                            ) : (
                              fmtPrice(row.close)
                            )}
                          </td>
                          <td
                            className={`tp-rk-num ${pctTone} ${
                              isSortedCol("change") ? "is-sorted-col" : ""
                            }`}
                          >
                            {fmtSigned(row.change)}
                          </td>
                          <td
                            className={`tp-rk-num ${pctTone} ${
                              isSortedCol("changePct") ? "is-sorted-col" : ""
                            }`}
                          >
                            <span className="tp-rk-pct-text">
                              {fmtSignedPct(row.changePct)}
                            </span>
                          </td>
                          <td
                            className={`tp-rk-center ${
                              isSortedCol("intradayBodyPct") ? "is-sorted-col" : ""
                            }`}
                          >
                            <div className="tp-rk-candle-cell">
                              <DailyCandleSvg row={row} />
                            </div>
                          </td>
                          <td
                            className={`tp-rk-num ${
                              isSortedCol("amplitudePct") ? "is-sorted-col" : ""
                            }`}
                          >
                            {fmtPct(row.amplitudePct)}
                          </td>
                          <td
                            className={`tp-rk-num tp-rk-vol-num ${
                              isSortedCol("volumeLots") ? "is-sorted-col" : ""
                            }`}
                          >
                            {fmtLots(row.volumeLots, row.volumeShares)}
                          </td>
                          <td
                            className={`tp-rk-num ${biasTone} ${
                              isSortedCol("ma60BiasPct") ? "is-sorted-col" : ""
                            }`}
                          >
                            {row.ma60BiasPct !== null ? (
                              <span className="tp-rk-ma-cell">
                                <span>{fmtSignedPct(row.ma60BiasPct)}</span>
                                {row.ma60State === "ABOVE" && (
                                  <span className="tp-rk-ma-state">站上</span>
                                )}
                                {row.ma60State === "BELOW" && (
                                  <span className="tp-rk-ma-state">跌破</span>
                                )}
                              </span>
                            ) : (
                              <span className="tp-rk-flat">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <footer className="tp-rk-footer">
              <span>
                顯示前 {displayedRows.length.toLocaleString("zh-TW")} 檔（符合條件共{" "}
                {totalBoardMatches.toLocaleString("zh-TW")} 檔）
              </span>
              <span>
                資料來源：證交所／櫃買中心盤後官方日線 · 缺失欄位保留「—」不補零
              </span>
            </footer>
          </>
        )}
      </PageContainer>
    </AppShell>
  );
}
