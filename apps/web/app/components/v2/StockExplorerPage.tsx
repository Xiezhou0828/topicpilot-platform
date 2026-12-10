"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Shuffle } from "lucide-react";
import { AppShell, Card, EmptyState, FavoriteStar, PageContainer } from "./V2Foundation";
import { STOCK_LIST_MARKETS, fetchFormalStocks, getFormalApiBaseUrl, listingLabel, marketLabel, type StockApiItem, type StockApiResource, type StockListQuery } from "../../lib/stock-api";
import { selectStockQuote } from "../../lib/stock-eod-presenter.mjs";
import { fetchTopics, type TopicResource, type TopicSummary } from "../../lib/topic-api";
import { useFavoritesState } from "../FavoriteButton";
import { useSnapshot } from "../../lib/snapshot-store";
import type { StockView } from "../../lib/types";
import { StockEncyclopediaDrawer, type StockDrawerItem } from "./StockEncyclopediaDrawer";
import { projectStockSidebarResearch, type StockSidebarResearchView } from "../../lib/stock-sidebar-research";
import "./stock-encyclopedia-dex.css";

type TopicRelationBadge = {
  slug: string;
  name: string;
  role: string | null;
  relationType: string | null;
  relationWeight: number | null;
};

type ExplorerRow = {
  code: string;
  name: string;
  market: string | null;
  listing: string | null;
  exchange: string | null;
  price: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
  previousClose: number | null;
  volume: number | null;
  turnover: number | null;
  ma20: number | null;
  ma60: number | null;
  ma60State: string | null;
  summary: string | null;
  dataFreshness: string | null;
  dataDate: string | null;
  updatedAt: string | null;
  topics: TopicRelationBadge[];
  mainTopic: { name: string; grade?: string | null; state?: string | null; lifecycle?: string | null } | null;
  research: StockSidebarResearchView | null;
  isPreview: boolean;
};

const SKELETON_COUNT = 12;

function formatPrice(value: number | null): string {
  return typeof value === "number" ? value.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}

function formatChangeMagnitude(value: number | null): string {
  return typeof value === "number" ? `${Math.abs(value).toFixed(2)}%` : "—";
}

function quoteToneClass(value: number | null): string {
  if (typeof value !== "number") return "tp-muted";
  if (value > 0) return "tp-stock-up";
  if (value < 0) return "tp-stock-down";
  return "tp-stock-flat";
}

function ChangeTriangle({ direction }: { direction: "up" | "down" }) {
  return (
    <svg
      className="tp-stock-triangle"
      viewBox="0 0 10 9"
      width="9"
      height="8"
      aria-hidden="true"
    >
      {direction === "up" ? (
        <polygon points="5,0.6 9.6,8.4 0.4,8.4" fill="currentColor" />
      ) : (
        <polygon points="0.4,0.6 9.6,0.6 5,8.4" fill="currentColor" />
      )}
    </svg>
  );
}

function sortTopicsByPriority(relations: TopicRelationBadge[]): TopicRelationBadge[] {
  return [...relations].sort((a, b) => {
    const aPrimary = a.relationType === "PRIMARY" ? 1 : 0;
    const bPrimary = b.relationType === "PRIMARY" ? 1 : 0;
    if (aPrimary !== bPrimary) return bPrimary - aPrimary;
    const aWeight = a.relationWeight ?? 0;
    const bWeight = b.relationWeight ?? 0;
    if (aWeight !== bWeight) return bWeight - aWeight;
    return a.name.localeCompare(b.name, "zh-Hant");
  });
}

function fromFormal(item: StockApiItem): ExplorerRow {
  const quote = selectStockQuote(item);
  const eod = quote.source === "EOD_SOURCE" ? item.eod : null;
  const sortedTopics = sortTopicsByPriority(
    (item.topicRelations ?? []).map((relation) => ({
      slug: relation.topicSlug,
      name: relation.topicName,
      role: relation.topicRole,
      relationType: relation.relationType ?? null,
      relationWeight: typeof relation.relationWeight === "number" ? relation.relationWeight : null,
    })),
  );
  return {
    code: item.code,
    name: item.name ?? item.code,
    market: item.market,
    listing: item.listing,
    exchange: item.exchange,
    price: quote.price,
    changePct: quote.changePct,
    high: eod?.high ?? null,
    low: eod?.low ?? null,
    previousClose: eod?.previousClose ?? null,
    volume: quote.volume,
    turnover: eod?.turnover ?? null,
    ma20: item.technicalEvidence?.ma20 ?? null,
    ma60: item.technicalEvidence?.ma60 ?? null,
    ma60State: typeof item.ma60State === "string" ? item.ma60State : null,
    summary: item.summary,
    dataFreshness: item.dataFreshness,
    dataDate: eod?.tradingDate ?? item.retrievedAt,
    updatedAt: eod?.retrievedAt ?? item.retrievedAt,
    topics: sortedTopics,
    mainTopic: item.mainTopic,
    research: projectStockSidebarResearch(item),
    isPreview: false,
  };
}

function fromPreview(item: StockView): ExplorerRow {
  return {
    code: item.code,
    name: item.name ?? item.code,
    market: null,
    listing: null,
    exchange: null,
    price: null,
    changePct: null,
    high: null,
    low: null,
    previousClose: null,
    volume: item.volume,
    turnover: null,
    ma20: item.screener.ma20,
    ma60: item.screener.ma60,
    ma60State: null,
    summary: null,
    dataFreshness: item.dataFreshness,
    dataDate: item.dataDate,
    updatedAt: item.updatedAt,
    topics: [],
    mainTopic: null,
    research: null,
    isPreview: true,
  };
}

function compareCode(a: ExplorerRow, b: ExplorerRow): number {
  return a.code.localeCompare(b.code, "en", { numeric: true });
}

function companyTopics(row: ExplorerRow): { primary: string; related: string[]; extraCount: number; empty: boolean } {
  if (row.isPreview) return { primary: "題材資料尚未提供", related: [], extraCount: 0, empty: true };
  if (row.mainTopic?.name) {
    const others = row.topics.filter((t) => t.name !== row.mainTopic?.name).map((t) => t.name);
    return {
      primary: row.mainTopic.name,
      related: others.slice(0, 2),
      extraCount: Math.max(0, others.length - 2),
      empty: false,
    };
  }
  if (row.topics.length === 0) {
    return { primary: "題材資料尚未提供", related: [], extraCount: 0, empty: true };
  }
  const rest = row.topics.slice(1).map((t) => t.name);
  return {
    primary: row.topics[0].name,
    related: rest.slice(0, 2),
    extraCount: Math.max(0, rest.length - 2),
    empty: false,
  };
}

function toDrawerItem(row: ExplorerRow): StockDrawerItem {
  return {
    code: row.code,
    name: row.name,
    market: row.market,
    exchange: row.exchange,
    listing: row.listing,
    price: row.price,
    changePct: row.changePct,
    high: row.high,
    low: row.low,
    previousClose: row.previousClose,
    volume: row.volume,
    ma20: row.ma20,
    ma60: row.ma60,
    summary: row.summary,
    dataFreshness: row.dataFreshness,
    updatedAt: row.updatedAt,
    dataDate: row.dataDate,
    topics: row.topics.map((topic) => ({ name: topic.name, slug: topic.slug, role: topic.role })),
    mainTopic: row.mainTopic,
    research: row.research,
    isPreview: row.isPreview,
  };
}

export default function StockExplorerPage() {
  const { bundle } = useSnapshot();
  const { isFavorite, toggle: toggleFavorite } = useFavoritesState();
  const [resource, setResource] = useState<StockApiResource | null>(null);
  const [topicResource, setTopicResource] = useState<TopicResource<TopicSummary[]> | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [market, setMarket] = useState("all");
  const [topic, setTopic] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [selectedRow, setSelectedRow] = useState<ExplorerRow | null>(null);
  const [drawerClosing, setDrawerClosing] = useState(false);
  const requestIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const query = useMemo<StockListQuery>(() => ({
    search: search || undefined,
    market: market === "all" ? undefined : market,
    topic: topic || undefined,
    sort: "symbolAsc",
    limit: 1000,
    offset: 0,
  }), [market, search, topic]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadFormal = useCallback(async (nextQuery: StockListQuery) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const next = await fetchFormalStocks(nextQuery, { signal: controller.signal });
    if (requestId === requestIdRef.current) setResource(next);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadFormal(query), 0);
    return () => {
      window.clearTimeout(timer);
      controllerRef.current?.abort();
    };
  }, [loadFormal, query]);

  useEffect(() => {
    let active = true;
    void fetchTopics().then((next) => {
      if (active) setTopicResource(next);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!getFormalApiBaseUrl()) return;
    const timer = window.setInterval(() => void loadFormal(query), 60_000);
    return () => window.clearInterval(timer);
  }, [loadFormal, query]);

  const baseRows = useMemo(() => {
    if (resource?.source === "api") return (resource.data ?? []).map(fromFormal);
    if (resource?.source === "unavailable") return [];
    return bundle.stockUniverse.map(fromPreview);
  }, [bundle.stockUniverse, resource]);

  const rows = useMemo(() => {
    const normalized = search.toLocaleLowerCase("zh-TW");
    return baseRows.filter((row) => {
      const searchMatch = !normalized || `${row.code} ${row.name}`.toLocaleLowerCase("zh-TW").includes(normalized);
      const marketMatch = market === "all" || row.market === market;
      const topicMatch = !topic || row.topics.some((item) => item.slug === topic);
      const favoriteMatch = !favoriteOnly || isFavorite(row.code, row.market);
      return searchMatch && marketMatch && topicMatch && favoriteMatch;
    }).sort(compareCode);
  }, [baseRows, favoriteOnly, isFavorite, market, search, topic]);

  const collectedCount = useMemo(
    () => baseRows.reduce((acc, row) => acc + (isFavorite(row.code, row.market) ? 1 : 0), 0),
    [baseRows, isFavorite],
  );

  const previewMode = resource?.source !== "api";
  const topicOptions = topicResource?.source === "api" ? (topicResource.data ?? []).filter((item) => item.kind === "LEAF") : [];
  const universeTotal = resource?.source === "api" && Number.isFinite(resource.universe.total)
    ? resource.universe.total
    : baseRows.length;
  const hasActiveFilter = Boolean(search || market !== "all" || topic || favoriteOnly);
  const stockCountLabel = hasActiveFilter
    ? `${rows.length} / ${universeTotal} 檔股票`
    : `${rows.length} 檔股票`;
  const selectedDrawerItem = useMemo(() => selectedRow ? toDrawerItem(selectedRow) : null, [selectedRow]);
  const requestDrawerClose = useCallback(() => setDrawerClosing(true), []);
  const finishDrawerClose = useCallback(() => {
    setSelectedRow(null);
    setDrawerClosing(false);
  }, []);

  const openRandomEntry = useCallback(() => {
    if (!rows.length) return;
    const pool = rows.length > 1 && selectedRow
      ? rows.filter((r) => r.code !== selectedRow.code)
      : rows;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) {
      setSelectedRow(pick);
      setDrawerClosing(false);
    }
  }, [rows, selectedRow]);

  return <AppShell currentPath="/stocks">
    <PageContainer title="股票圖鑑" description="探索全市場股票，從公司、題材與研究資料找到想了解的個股。" className="tp-stock-explorer-page">
      <section className="tp-stock-universe-section" aria-label="股票瀏覽控制與清單">
        <div className="tp-stock-browse-meta">
          <div className="tp-stock-dex-counters">
            <span aria-live="polite">{stockCountLabel}</span>
            {collectedCount > 0 && <span className="tp-stock-dex-collected">已收錄 {collectedCount} 檔</span>}
          </div>
          <span>依代號排序</span>
        </div>
        <Card className="tp-stock-universe-toolbar">
          <label className="tp-stock-universe-search"><span>搜尋</span><input type="search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="搜尋股票名稱或代號" aria-label="搜尋股票名稱或代號" /></label>
          <label><span>市場</span><select value={market} onChange={(event) => setMarket(event.target.value)} disabled={previewMode}><option value="all">全部市場</option>{STOCK_LIST_MARKETS.map((item) => <option value={item} key={item}>{marketLabel(item) ?? item}</option>)}</select></label>
          <label><span>題材</span><select value={topic} onChange={(event) => setTopic(event.target.value)} disabled={previewMode || topicResource?.source !== "api"}><option value="">全部題材</option>{topicOptions.map((item) => <option value={item.slug} key={item.slug}>{item.name}</option>)}</select></label>
          <button type="button" className={`tp-stock-collection-toggle ${favoriteOnly ? "is-active" : ""}`} aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly((value) => !value)}>☆ 我的收藏</button>
          <button type="button" className="tp-stock-dex-random" onClick={openRandomEntry} disabled={rows.length === 0} title="隨機抽出一檔公司圖鑑快速檢視">
            <Shuffle size={13} aria-hidden="true" />
            <span>隨機探索</span>
          </button>
        </Card>
        {resource === null ? (
          <div className="tp-stock-card-grid tp-stock-dex-grid" aria-label="正在載入股票清單" aria-busy="true">
            {Array.from({ length: SKELETON_COUNT }).map((_, index) => (
              <div className="tp-stock-dex-skeleton" key={index}>
                <div className="tp-stock-dex-skeleton-line is-title" />
                <div className="tp-stock-dex-skeleton-line is-code" />
                <div className="tp-stock-dex-skeleton-line is-trait" />
                <div className="tp-stock-dex-skeleton-line is-subtrait" />
                <div className="tp-stock-dex-skeleton-quote">
                  <span className="tp-stock-dex-skeleton-line is-price" />
                  <span className="tp-stock-dex-skeleton-line is-pct" />
                </div>
              </div>
            ))}
          </div>
        ) : resource.source === "unavailable" ? (
          <Card><EmptyState title="股票資料暫時無法載入" description="資料連線目前異常，請稍後再試。" /></Card>
        ) : rows.length === 0 ? (
          <Card><EmptyState title="沒有符合目前條件的股票" description={favoriteOnly ? "尚未收藏符合條件的股票。" : "請調整搜尋條件。"} /></Card>
        ) : (
          <div className="tp-stock-card-grid tp-stock-dex-grid">
            {rows.map((row) => {
              const collected = isFavorite(row.code, row.market);
              const topicsInfo = companyTopics(row);
              const exchangeText = listingLabel(row.listing) ?? marketLabel(row.market);
              const tone = row.isPreview || row.changePct === null ? "tp-muted" : quoteToneClass(row.changePct);

              return (
                <div className={`tp-stock-card-wrap tp-stock-dex-wrap${collected ? " is-collected" : ""}`} key={row.code}>
                  <button type="button" className="tp-stock-card" data-collected={collected ? "true" : undefined} data-selected={selectedRow?.code === row.code ? "true" : undefined} onClick={() => { setSelectedRow(row); setDrawerClosing(false); }} aria-label={`快速檢視 ${row.name} ${row.code}`}>
                    <span className="tp-stock-dex-head">
                      <strong className="tp-stock-dex-name">{row.name}</strong>
                      <span className="tp-stock-dex-index">
                        <span className="tp-stock-dex-no">No.{row.code}</span>
                        {exchangeText && (
                          <>
                            <span className="tp-stock-dex-sep" aria-hidden="true">·</span>
                            <span>{exchangeText}</span>
                          </>
                        )}
                      </span>
                    </span>

                    <span className={`tp-stock-dex-profile${topicsInfo.empty ? " is-empty" : ""}`} title={row.topics.map((t) => t.name).join(" · ") || topicsInfo.primary}>
                      <span className="tp-stock-dex-trait-primary">{topicsInfo.primary}</span>
                      {topicsInfo.related.length > 0 && (
                        <span className="tp-stock-dex-related">
                          {topicsInfo.related.join(" · ")}
                          {topicsInfo.extraCount > 0 ? ` +${topicsInfo.extraCount}` : ""}
                        </span>
                      )}
                    </span>

                    <span className="tp-stock-card-quote tp-stock-dex-quote">
                      <strong className={row.isPreview || row.changePct === null ? undefined : tone}>
                        {row.isPreview ? "—" : formatPrice(row.price)}
                      </strong>
                      <em className={row.isPreview ? "tp-muted" : tone}>
                        {row.isPreview || row.changePct === null ? (
                          "—"
                        ) : (
                          <>
                            {row.changePct > 0 && <ChangeTriangle direction="up" />}
                            {row.changePct < 0 && <ChangeTriangle direction="down" />}
                            <span>{formatChangeMagnitude(row.changePct)}</span>
                          </>
                        )}
                      </em>
                    </span>
                  </button>
                  <FavoriteStar active={collected} onClick={(event) => { event.stopPropagation(); toggleFavorite(row.code, { market: row.market, displayLabel: row.name }); }} />
                </div>
              );
            })}
          </div>
        )}
      </section>
    </PageContainer>
    {selectedDrawerItem && <StockEncyclopediaDrawer stock={selectedDrawerItem} isClosing={drawerClosing} onClose={requestDrawerClose} onExited={finishDrawerClose} />}
  </AppShell>;
}
