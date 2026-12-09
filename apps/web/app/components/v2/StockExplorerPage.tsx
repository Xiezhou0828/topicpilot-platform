"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell, Card, EmptyState, FavoriteStar, PageContainer } from "./V2Foundation";
import { fetchFormalStocks, getFormalApiBaseUrl, listingLabel, marketLabel, type StockApiItem, type StockApiResource, type StockListQuery } from "../../lib/stock-api";
import { fetchTopics, type TopicResource, type TopicSummary } from "../../lib/topic-api";
import { useFavoritesState } from "../FavoriteButton";
import { useSnapshot } from "../../lib/snapshot-store";
import type { StockView } from "../../lib/types";
import { StockEncyclopediaDrawer, type StockDrawerItem } from "./StockEncyclopediaDrawer";
import { projectStockSidebarResearch, type StockSidebarResearchView } from "../../lib/stock-sidebar-research";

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
  summary: string | null;
  dataFreshness: string | null;
  dataDate: string | null;
  updatedAt: string | null;
  topics: Array<{ slug: string; name: string; role: string | null }>;
  mainTopic: { name: string; grade?: string | null; state?: string | null; lifecycle?: string | null } | null;
  research: StockSidebarResearchView | null;
  isPreview: boolean;
};

function formatPrice(value: number | null): string {
  return typeof value === "number" ? value.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}

function formatChange(value: number | null): string {
  return typeof value === "number" ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}%` : "—";
}

function initials(name: string, code: string): string {
  const compact = name.replace(/\s+/g, "");
  return (compact.slice(0, 2) || code.slice(0, 2)).toUpperCase();
}

function fromFormal(item: StockApiItem): ExplorerRow {
  return {
    code: item.code,
    name: item.name ?? item.code,
    market: item.market,
    listing: item.listing,
    exchange: item.exchange,
    price: item.eod?.close ?? item.price,
    changePct: item.eod?.changePct ?? item.changePct,
    high: item.eod?.high ?? null,
    low: item.eod?.low ?? null,
    previousClose: item.eod?.previousClose ?? null,
    volume: item.eod?.volume ?? item.volume,
    turnover: item.eod?.turnover ?? null,
    ma20: item.technicalEvidence?.ma20 ?? null,
    ma60: item.technicalEvidence?.ma60 ?? null,
    summary: item.summary,
    dataFreshness: item.dataFreshness,
    dataDate: item.eod?.tradingDate ?? item.retrievedAt,
    updatedAt: item.eod?.retrievedAt ?? item.retrievedAt,
    topics: (item.topicRelations ?? []).map((relation) => ({ slug: relation.topicSlug, name: relation.topicName, role: relation.topicRole })),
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

function topicSummary(row: ExplorerRow): string {
  if (row.isPreview) return "題材資料尚未提供";
  if (row.mainTopic?.name) return row.topics.length > 1 ? `${row.mainTopic.name} · +${row.topics.length - 1} 題材` : row.mainTopic.name;
  return row.topics.length ? `${row.topics.length} 個題材` : "題材資料尚未提供";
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

  const formalAvailable = resource?.source === "api";
  const previewMode = resource?.source !== "api";
  const topicOptions = topicResource?.source === "api" ? (topicResource.data ?? []).filter((item) => item.kind === "LEAF") : [];
  const marketOptions = formalAvailable
    ? Array.from(new Set(baseRows.map((row) => row.market).filter((item): item is string => Boolean(item)))).sort()
    : [];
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

  return <AppShell currentPath="/stocks">
    <PageContainer title="股票圖鑑" description="探索全市場股票，從公司、題材與研究資料找到想了解的個股。" className="tp-stock-explorer-page">
      <section className="tp-stock-universe-section" aria-label="股票瀏覽控制與清單">
        <div className="tp-stock-browse-meta"><span aria-live="polite">{stockCountLabel}</span><span>依代號排序</span></div>
        <Card className="tp-stock-universe-toolbar">
          <label className="tp-stock-universe-search"><span>搜尋</span><input type="search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="搜尋股票名稱或代號" aria-label="搜尋股票名稱或代號" /></label>
          <label><span>市場</span><select value={market} onChange={(event) => setMarket(event.target.value)} disabled={previewMode}><option value="all">全部市場</option>{marketOptions.map((item) => <option value={item} key={item}>{marketLabel(item) ?? item}</option>)}</select></label>
          <label><span>題材</span><select value={topic} onChange={(event) => setTopic(event.target.value)} disabled={previewMode || topicResource?.source !== "api"}><option value="">全部題材</option>{topicOptions.map((item) => <option value={item.slug} key={item.slug}>{item.name}</option>)}</select></label>
          <button type="button" className={`tp-stock-collection-toggle ${favoriteOnly ? "is-active" : ""}`} aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly((value) => !value)}>☆ 我的收藏</button>
        </Card>
        {resource === null ? <Card><EmptyState title="正在載入股票清單" description="股票資料正在準備中，請稍候。" /></Card> : resource.source === "unavailable" ? <Card><EmptyState title="股票資料暫時無法載入" description="資料連線目前異常，請稍後再試。" /></Card> : rows.length === 0 ? <Card><EmptyState title="沒有符合目前條件的股票" description={favoriteOnly ? "尚未收藏符合條件的股票。" : "請調整搜尋條件。"} /></Card> : <div className="tp-stock-card-grid">{rows.map((row) => <div className="tp-stock-card-wrap" key={row.code}>
          <button type="button" className="tp-stock-card" onClick={() => { setSelectedRow(row); setDrawerClosing(false); }} aria-label={`快速檢視 ${row.name} ${row.code}`}>
            <span className="tp-stock-card-identity"><span className="tp-stock-card-mark" aria-label="公司標誌尚未提供">{initials(row.name, row.code)}</span><span><strong>{row.name}</strong><small>{row.code}{listingLabel(row.listing) ?? marketLabel(row.market) ? ` · ${listingLabel(row.listing) ?? marketLabel(row.market)}` : ""}</small></span></span>
            <span className="tp-stock-card-topic">{topicSummary(row)}</span>
            <span className="tp-stock-card-quote"><strong>{row.isPreview ? "—" : formatPrice(row.price)}</strong><em className={row.changePct === null ? "tp-muted" : row.changePct >= 0 ? "tp-stock-up" : "tp-stock-down"}>{row.isPreview ? "—" : formatChange(row.changePct)}</em></span>
          </button>
          <FavoriteStar active={isFavorite(row.code, row.market)} onClick={(event) => { event.stopPropagation(); toggleFavorite(row.code, { market: row.market, displayLabel: row.name }); }} />
        </div>)}</div>}
      </section>
    </PageContainer>
    {selectedDrawerItem && <StockEncyclopediaDrawer stock={selectedDrawerItem} isClosing={drawerClosing} onClose={requestDrawerClose} onExited={finishDrawerClose} />}
  </AppShell>;
}
