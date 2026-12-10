"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fetchFormalStock, listingLabel, marketLabel, type StockApiItem } from "../../lib/stock-api";
import { selectStockQuote } from "../../lib/stock-eod-presenter.mjs";
import { projectStockSidebarResearch, type StockSidebarFormalTopic, type StockSidebarResearchView } from "../../lib/stock-sidebar-research";
import { useFavoritesState } from "../FavoriteButton";
import { FavoriteStar } from "./V2Foundation";

export type StockDrawerTopic = { name: string; slug?: string | null; role: string | null };
export type StockDrawerItem = {
  code: string;
  name: string;
  market?: string | null;
  exchange?: string | null;
  listing?: string | null;
  price: number | null;
  changePct: number | null;
  high?: number | null;
  low?: number | null;
  previousClose?: number | null;
  volume?: number | null;
  ma20?: number | null;
  ma60?: number | null;
  summary?: string | null;
  dataFreshness: string | null;
  updatedAt?: string | null;
  dataDate?: string | null;
  topics: StockDrawerTopic[];
  mainTopic?: { name: string; grade?: string | null; state?: string | null; lifecycle?: string | null } | null;
  research?: StockSidebarResearchView | null;
  isPreview?: boolean;
};

function money(value: number | null | undefined): string {
  return typeof value === "number" ? value.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}

function percentMagnitude(value: number | null | undefined): string {
  return typeof value === "number" ? Math.abs(value).toFixed(2) + "%" : "—";
}

function drawerQuoteTone(value: number | null | undefined): string {
  if (typeof value !== "number") return "tp-muted";
  if (value > 0) return "tp-stock-up";
  if (value < 0) return "tp-stock-down";
  return "tp-stock-flat";
}

function DrawerTriangle({ direction }: { direction: "up" | "down" }) {
  return (
    <svg className="tp-stock-triangle" viewBox="0 0 10 9" width="9" height="8" aria-hidden="true">
      {direction === "up" ? (
        <polygon points="5,0.6 9.6,8.4 0.4,8.4" fill="currentColor" />
      ) : (
        <polygon points="0.4,0.6 9.6,0.6 5,8.4" fill="currentColor" />
      )}
    </svg>
  );
}

function normalizeFormal(base: StockDrawerItem, detail: StockApiItem): StockDrawerItem {
  const quote = selectStockQuote(detail);
  const eod = quote.source === "EOD_SOURCE" ? detail.eod : null;
  return {
    ...base,
    code: detail.code,
    name: detail.name ?? detail.code,
    market: detail.market,
    exchange: detail.exchange,
    listing: detail.listing,
    price: quote.price,
    changePct: quote.changePct,
    high: eod?.high ?? null,
    low: eod?.low ?? null,
    previousClose: eod?.previousClose ?? null,
    volume: quote.volume,
    summary: detail.summary,
    dataFreshness: detail.dataFreshness,
    updatedAt: eod?.retrievedAt ?? detail.retrievedAt,
    dataDate: eod?.tradingDate ?? detail.retrievedAt,
    topics: (detail.topicRelations ?? []).map((relation) => ({ name: relation.topicName, slug: relation.topicSlug, role: relation.topicRole })),
    mainTopic: detail.mainTopic,
    research: projectStockSidebarResearch(detail),
    isPreview: false,
  };
}

function displayListing(stock: StockDrawerItem): string | null {
  return listingLabel(stock.listing) ?? marketLabel(stock.market);
}

function fallbackTopics(stock: StockDrawerItem): StockSidebarFormalTopic[] {
  return stock.topics.map((topic, index) => ({
    topicId: topic.slug ?? topic.name,
    topicName: topic.name,
    topicSlug: topic.slug ?? null,
    roleCode: null,
    roleLabel: null,
    relationshipSummary: null,
    evidenceRefs: [],
    researchVersion: null,
    displayOrder: index,
  }));
}

function formatTradingDate(value: string | null | undefined): string {
  return value ? "行情日期：" + value : "行情日期尚未提供";
}

export function StockEncyclopediaDrawer({ stock, onClose, onExited, presentation = "overlay", isClosing = false }: { stock: StockDrawerItem; onClose: () => void; onExited?: () => void; presentation?: "overlay" | "inline" | "push"; isClosing?: boolean }) {
  const { isFavorite, toggle: toggleFavorite } = useFavoritesState();
  const [formal, setFormal] = useState<StockDrawerItem | null>(null);
  const [expandedTopicCode, setExpandedTopicCode] = useState<string | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    closeButtonRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus();
    };
  }, [onClose]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = presentation === "overlay" ? "hidden" : previousOverflow;
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [presentation]);

  useEffect(() => {
    if (!isClosing || !onExited) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const timer = window.setTimeout(onExited, reducedMotion ? 0 : 280);
    return () => window.clearTimeout(timer);
  }, [isClosing, onExited]);

  useEffect(() => {
    let active = true;
    if (stock.isPreview) return () => { active = false; };
    void fetchFormalStock(stock.code).then((result) => {
      if (active && result.source === "api" && result.data) setFormal(normalizeFormal(stock, result.data));
    });
    return () => { active = false; };
  }, [stock]);

  const display = formal?.code === stock.code ? formal : stock;
  const motionClass = isClosing ? " is-closing" : "";
  const className = presentation === "inline"
    ? "tp-stock-encyclopedia-drawer--inline" + motionClass
    : presentation === "push"
      ? "tp-stock-encyclopedia-drawer--push" + motionClass
      : motionClass.trim();
  const market = marketLabel(display.market);
  const listing = displayListing(display);
  const sidebarResearch = display.research;
  const topics = sidebarResearch?.formalTopics ?? fallbackTopics(display);
  const showAllTopics = expandedTopicCode === display.code;
  const visibleTopics = showAllTopics ? topics : topics.slice(0, 3);
  const remainingTopicCount = Math.max(0, topics.length - visibleTopics.length);
  const intro = sidebarResearch?.companyIntro.text ?? null;
  const hasChange = typeof display.changePct === "number";

  const drawer = <aside className={"tp-stock-encyclopedia-drawer " + className} role="dialog" aria-modal={presentation === "overlay" ? true : undefined} aria-labelledby="stock-encyclopedia-title" onClick={(event) => event.stopPropagation()}>
    <header className="tp-stock-encyclopedia-header">
      <div className="tp-stock-encyclopedia-identity">
        <h2 id="stock-encyclopedia-title">{display.name}</h2>
        <span>{display.code}{listing ? " · " + listing : market ? " · " + market : ""}</span>
      </div>
      <div className="tp-stock-encyclopedia-actions">
        <div className="tp-stock-encyclopedia-quote" aria-label="股價與漲跌幅">
          <strong className={display.isPreview || !hasChange ? undefined : drawerQuoteTone(display.changePct)}>{display.isPreview ? "—" : money(display.price)}</strong>
          <span className={"tp-stock-change-inline " + (display.isPreview ? "tp-muted" : drawerQuoteTone(display.changePct))}>
            {display.isPreview ? (
              "行情待提供"
            ) : !hasChange ? (
              "漲跌幅待更新"
            ) : (
              <>
                <span>今日</span>
                {(display.changePct as number) > 0 && <DrawerTriangle direction="up" />}
                {(display.changePct as number) < 0 && <DrawerTriangle direction="down" />}
                <span>{percentMagnitude(display.changePct)}</span>
              </>
            )}
          </span>
          <small>{display.isPreview ? "行情日期尚未提供" : formatTradingDate(display.dataDate)}</small>
        </div>
        <FavoriteStar active={isFavorite(display.code, display.market)} onClick={() => toggleFavorite(display.code, { market: display.market, displayLabel: display.name })} />
        <button ref={closeButtonRef} type="button" className="tp-stock-close" aria-label="關閉個股快速檢視" title="關閉" onClick={onClose}><X size={18} aria-hidden="true" /></button>
      </div>
    </header>
    <div className="tp-stock-encyclopedia-body">
      <section className="tp-stock-encyclopedia-section tp-stock-encyclopedia-intro" aria-labelledby="stock-drawer-intro-title">
        <div className="tp-stock-encyclopedia-section-heading"><h3 id="stock-drawer-intro-title">公司簡介</h3></div>
        {intro ? <p className="tp-stock-encyclopedia-summary">{intro}</p> : <p className="tp-stock-encyclopedia-muted">公司簡介暫未提供。</p>}
      </section>
      <section className="tp-stock-encyclopedia-section" aria-labelledby="stock-drawer-topics-title">
        <div className="tp-stock-encyclopedia-section-heading"><h3 id="stock-drawer-topics-title">相關題材</h3><span>{topics.length} 個正式題材</span></div>
        {topics.length ? <div className="tp-stock-encyclopedia-topics">
          {visibleTopics.map((topic) => <article className="tp-stock-encyclopedia-topic" key={topic.topicId}>
            <div className="tp-stock-encyclopedia-topic-title">
              {topic.topicSlug ? <Link href={"/topics/" + encodeURIComponent(topic.topicSlug)}><strong>{topic.topicName}</strong></Link> : <strong>{topic.topicName}</strong>}
              {topic.roleLabel && <span>{topic.roleLabel}</span>}
            </div>
            {topic.relationshipSummary && <p>{topic.relationshipSummary}</p>}
          </article>)}
          {remainingTopicCount > 0 && <button type="button" className="tp-stock-encyclopedia-expand" onClick={() => setExpandedTopicCode(display.code)}>查看其餘 {remainingTopicCount} 個題材</button>}
        </div> : <p className="tp-stock-encyclopedia-muted">相關題材暫未提供。</p>}
      </section>
      <Link href={"/stocks/" + encodeURIComponent(display.code)} className="tp-button tp-button--secondary tp-stock-encyclopedia-cta">查看完整個股分析 <span aria-hidden="true">→</span></Link>
    </div>
  </aside>;
  return presentation === "inline" || presentation === "push" ? drawer : <div className={"tp-stock-encyclopedia-layer" + (isClosing ? " is-closing" : "")} role="presentation" onClick={onClose}>{drawer}</div>;
}
