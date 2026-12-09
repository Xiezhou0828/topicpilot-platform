"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  fetchFormalStockHistory,
  type StockApiItem,
  type StockHistoryPoint,
  type StockHistoryRead,
} from "../../lib/stock-api";
import type { StockTechnicalPublicationRead } from "../../lib/stock-api";
import type { StockView } from "../../lib/types";
import { getOperatingMatrix, type CompanyResearchViewV2 } from "../../lib/stock-research-preview";

type Period = "1M" | "3M" | "6M" | "1Y";
type HistoryStatus = "LOADING" | "AVAILABLE" | "EMPTY" | "UNAVAILABLE" | "ERROR";

export type OverviewTopic = {
  name: string;
  href: string | null;
  role: string | null;
  weight: number | null;
};

type StockOverviewV1Props = {
  symbol: string;
  formal: StockApiItem | null;
  preview: StockView | null;
  research: CompanyResearchViewV2 | null;
  technical: StockTechnicalPublicationRead | null;
  topics: OverviewTopic[];
  onOpenTechnical: () => void;
  onOpenChip: () => void;
  onOpenTopics: () => void;
};

type HistoryState = {
  status: HistoryStatus;
  data: StockHistoryRead | null;
  error: string | null;
};

const PERIODS: Array<{ id: Period; label: string; months: number }> = [
  { id: "1M", label: "1 個月", months: 1 },
  { id: "3M", label: "3 個月", months: 3 },
  { id: "6M", label: "6 個月", months: 6 },
  { id: "1Y", label: "1 年", months: 12 },
];

const EMPTY_VALUE = "尚未提供";

function formatNumber(value: number | null | undefined, digits = 2): string {
  return typeof value === "number"
    ? value.toLocaleString("zh-TW", { minimumFractionDigits: digits, maximumFractionDigits: digits })
    : EMPTY_VALUE;
}

function formatPercent(value: number | null | undefined): string {
  return typeof value === "number" ? `${value >= 0 ? "+" : ""}${value.toFixed(2)}%` : EMPTY_VALUE;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return EMPTY_VALUE;
  return value.slice(0, 10);
}

function translateState(value: string | null | undefined): string {
  if (!value) return EMPTY_VALUE;
  const labels: Record<string, string> = {
    ABOVE_MA20: "位於月線之上",
    BELOW_MA20: "位於月線之下",
    ABOVE_MA60: "位於季線之上",
    BELOW_MA60: "位於季線之下",
    BULLISH: "偏多結構",
    BEARISH: "偏弱結構",
    NEUTRAL: "中性",
    STRONG: "偏強",
    WEAK: "偏弱",
    NORMAL: "正常",
    HIGH: "偏高",
    LOW: "偏低",
    RISING: "上升",
    FALLING: "下降",
    FLAT: "持平",
  };
  return labels[value.trim().toUpperCase()] ?? value;
}

function translateReason(value: string | null | undefined): string {
  if (!value) return EMPTY_VALUE;
  const normalized = value.trim().toUpperCase();
  const insufficient = normalized.match(/^INSUFFICIENT_ACCEPTED_PRICE_HISTORY:(\d+)\/(\d+)$/);
  if (insufficient) return `歷史價格資料目前不足（已接受 ${insufficient[1]}／${insufficient[2]} 筆）`;
  if (normalized === "EVENT_LOOKUP_UNAVAILABLE") return "事件查核資料暫不可用";
  if (normalized === "NO_FORMAL_SIGNAL") return "目前沒有正式訊號摘要";
  return value;
}

function historyStatus(data: StockHistoryRead): HistoryStatus {
  return data.items.some((item) => item.close !== null) && data.coverageState !== "EMPTY" ? "AVAILABLE" : "EMPTY";
}

function useHistoryData(symbol: string, market: string | null): HistoryState {
  const [state, setState] = useState<HistoryState>({ status: "LOADING", data: null, error: null });

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const today = new Date();
    const from = new Date(today);
    from.setUTCFullYear(from.getUTCFullYear() - 1);
    void fetchFormalStockHistory(symbol, {
      market,
      from: from.toISOString().slice(0, 10),
      to: today.toISOString().slice(0, 10),
      limit: 200,
      signal: controller.signal,
    }).then((result) => {
      if (!active) return;
      if (result.source === "api" && result.data) {
        setState({ status: historyStatus(result.data), data: result.data, error: null });
      } else {
        setState({ status: result.state ?? "ERROR", data: null, error: result.error });
      }
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [market, symbol]);

  return state;
}

function distinctTradingDays(items: StockHistoryPoint[]): StockHistoryPoint[] {
  const byDate = new Map<string, StockHistoryPoint>();
  for (const item of items) {
    if (item.close === null || byDate.has(item.tradingDate)) continue;
    byDate.set(item.tradingDate, item);
  }
  return [...byDate.values()].sort((left, right) => left.tradingDate.localeCompare(right.tradingDate));
}

function periodItems(data: StockHistoryRead | null, period: Period): StockHistoryPoint[] {
  if (!data) return [];
  const points = distinctTradingDays(data.items);
  const config = PERIODS.find((item) => item.id === period) ?? PERIODS[1];
  const anchor = points.at(-1)?.tradingDate;
  if (!anchor) return points;
  const start = new Date(`${anchor}T00:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - config.months);
  const from = start.toISOString().slice(0, 10);
  return points.filter((item) => item.tradingDate >= from);
}

function SectionHeading({ title, note, action }: { title: string; note?: string; action?: ReactNode }) {
  return <div className="tp-overview-v1-heading"><div><h2>{title}</h2>{note ? <span>{note}</span> : null}</div>{action}</div>;
}

function Missing({ title, description }: { title: string; description: string }) {
  return <div className="tp-overview-v1-missing"><strong>{title}</strong><p>{description}</p></div>;
}

function firstSentence(value: string | null | undefined): string | null {
  const normalized = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!normalized) return null;
  return normalized.split(/[。！？]/)[0].trim() || normalized;
}

function formatShare(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${(value <= 1 ? value * 100 : value).toFixed(1)}%`;
}

function compactResearchText(value: string | null | undefined): string | null {
  const normalized = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!normalized) return null;
  return normalized.split(/[。！？]/)[0].trim() || normalized;
}

function buildFuturePositioning(overview: ReturnType<typeof getOverviewGroup>, growthRisk: ReturnType<typeof getOverviewGroup>, fallback: string | null | undefined): string {
  const base = firstSentence(overview?.positioning ?? overview?.summary ?? fallback) ?? "公司定位尚未提供";
  const leadingTheme = growthRisk?.investmentThemes?.find((theme) => theme.themeTitle && theme.opportunity?.summary);
  if (!leadingTheme) return base;
  return `${base}；前瞻重點聚焦${leadingTheme.themeTitle}。`;
}

function getOverviewGroup(view: CompanyResearchViewV2 | null, id: string): CompanyResearchViewV2["groups"][number] | null {
  return view?.groups.find((group) => group.id === id) ?? null;
}

type IdentityStory = { label: string; text: string };

function buildIdentityStories(research: CompanyResearchViewV2 | null): IdentityStory[] {
  const overview = getOverviewGroup(research, "company_overview");
  const business = getOverviewGroup(research, "business_structure");
  const growthRisk = getOverviewGroup(research, "growth_and_risks");
  const matrix = getOperatingMatrix(business);
  const operatingRows = matrix
    .filter((row) => typeof row.profit?.value === "number" && Number.isFinite(row.profit.value))
    .sort((left, right) => (right.profit?.value ?? -Infinity) - (left.profit?.value ?? -Infinity));
  const primaryProfit = operatingRows.find((row) => !/其他|轉投資/u.test(row.name)) ?? operatingRows[0] ?? null;
  const negativeProfit = operatingRows.find((row) => (row.profit?.value ?? 0) < 0) ?? null;
  const primaryShare = formatShare(primaryProfit?.revenue?.share);
  const stripNumericDetail = (value: string): string => value.replace(/[0-9０-９]+(?:[.,，．][0-9０-９]+)?/g, "").replace(/\s{2,}/g, " ").trim();
  const conciseDirection = (value: string | null | undefined, fallback: string): string =>
    stripNumericDetail(compactResearchText(value) ?? fallback).replace(/[；;]$/u, "");
  const profitText = primaryProfit
    ? conciseDirection(`${primaryProfit.name}${primaryShare ? "是目前最大的收入來源，亦是主要本業獲利引擎" : "是目前可辨識的主要本業獲利引擎"}${negativeProfit ? `；${negativeProfit.name}仍是拖累項目` : ""}。`, "部門獲利結構尚未完整揭露，暫不推論獲利貢獻。")
    : "部門獲利結構尚未完整揭露，暫不推論獲利貢獻。";

  const leadTheme = growthRisk?.investmentThemes?.find((theme) => theme.opportunity?.summary);
  const leadGrowth = growthRisk?.growthFactors?.find((factor) => factor.summary || factor.mechanism);
  const transformationText = leadTheme
    ? conciseDirection(leadTheme.opportunity.summary, "高階產品需求與規格升級支持轉型動能。")
    : leadGrowth
      ? conciseDirection(leadGrowth.summary ?? leadGrowth.mechanism, "產品需求與規格升級支持轉型動能。")
      : "產品規格、認證與量產進度尚未取得足夠來源。";

  const riskTheme = growthRisk?.investmentThemes?.find((theme) => /成本|利差|化工|聚酯|價差/u.test(theme.themeTitle) && theme.risk?.summary)
    ?? growthRisk?.investmentThemes?.find((theme) => /報價|供給|景氣/u.test(theme.themeTitle) && theme.risk?.summary)
    ?? growthRisk?.investmentThemes?.find((theme) => theme.risk?.summary);
  const riskFactor = growthRisk?.riskFactors?.find((factor) => /成本|利差|化工|聚酯|報價|供給|景氣|需求/u.test(`${factor.name} ${factor.summary ?? factor.mechanism ?? ""}`))
    ?? growthRisk?.riskFactors?.find((factor) => factor.summary || factor.mechanism);
  const riskText = riskTheme
    ? conciseDirection(riskTheme.risk.summary, "成本轉嫁與利差波動可能侵蝕獲利。")
    : riskFactor
      ? conciseDirection(riskFactor.summary ?? riskFactor.mechanism, "景氣與成本轉嫁可能侵蝕獲利。")
      : conciseDirection(null, "成本轉嫁、利差與景氣循環資料尚未完整揭露，暫保留為觀察項目。");

  return [
    { label: "獲利核心", text: profitText },
    { label: "轉型動能", text: transformationText },
    { label: "景氣風險", text: riskText },
  ];
}

function CompanyIdentityBoard({ symbol, research, topics }: { symbol: string; research: CompanyResearchViewV2 | null; topics: OverviewTopic[] }) {
  const overview = getOverviewGroup(research, "company_overview");
  const business = getOverviewGroup(research, "business_structure");
  const growthRisk = getOverviewGroup(research, "growth_and_risks");
  const positioning = buildFuturePositioning(overview, growthRisk, research?.summary);
  const stories = buildIdentityStories(research);
  const revenueSummary = getOperatingMatrix(business)
    .filter((row) => typeof row.revenue?.share === "number" && Number.isFinite(row.revenue.share))
    .sort((left, right) => (right.revenue?.share ?? -Infinity) - (left.revenue?.share ?? -Infinity));
  return <section className="tp-overview-v1-identity-board tp-overview-v1-identity-board--wide p-0" aria-labelledby="stock-overview-identity-title">
    <div className="tp-overview-v1-identity-thesis">
      <div className="tp-overview-v1-dashboard-card-heading tp-overview-v1-identity-section-heading">
        <div><h2 id="stock-overview-identity-title">投資論述核心與定位</h2></div>
      </div>
      <p className="tp-overview-v1-identity-positioning text-base font-normal text-primary leading-relaxed">{positioning}</p>
      <ul className="tp-overview-v1-identity-stories">
        {stories.map((story) => <li key={story.label}>
          <span className="tp-overview-v1-identity-story-label text-xs font-medium text-secondary">{story.label}</span>
          <span className="tp-overview-v1-identity-story-text text-sm text-neutral-800">{story.text}</span>
        </li>)}
      </ul>
    </div>
    <div className="tp-overview-v1-identity-topic-nav">
      <div className="tp-overview-v1-dashboard-card-heading tp-overview-v1-identity-section-heading">
        <div><h2>關聯投資題材</h2></div>
      </div>
      {topics.length ? <div className="tp-overview-v1-identity-topic-pills flex flex-wrap gap-2 mt-3">
        {topics.map((topic) => <Link key={`${topic.name}-${topic.role}`} className="tp-overview-v1-identity-topic-pill bg-neutral-100/80 px-3 py-1 text-xs rounded-full text-secondary hover:bg-primary hover:text-white cursor-pointer" href={topic.href ?? `/stocks/${symbol}?tab=topics`} aria-label={`查看${topic.name}題材關聯`}>
          {topic.name}
        </Link>)}
      </div> : <p className="tp-overview-v1-identity-topic-empty text-secondary">正式題材資料尚未提供</p>}
      {revenueSummary.length ? <div className="tp-overview-v1-revenue-summary" aria-label="營收結構摘要">
        <div className="tp-overview-v1-dashboard-card-heading tp-overview-v1-revenue-summary-heading">
          <div><h2>營收結構</h2></div>
        </div>
        <div className="tp-overview-v1-revenue-summary-list">
          {revenueSummary.map((row) => <div key={row.id}><span>{row.name}</span><strong>{formatShare(row.revenue?.share)}</strong></div>)}
        </div>
      </div> : null}
    </div>
  </section>;
}

function MiniTechnicalDashboard({
  formal,
  preview,
  symbol,
  historyState,
  onOpenTechnical,
}: {
  formal: StockApiItem | null;
  preview: StockView | null;
  symbol: string;
  historyState: HistoryState;
  onOpenTechnical: () => void;
}) {
  const points = useMemo(() => distinctTradingDays(historyState.data?.items ?? []).slice(-60), [historyState.data]);
  const chart = useMemo(() => {
    if (points.length < 2) return null;
    const width = 420;
    const height = 112;
    const inset = { left: 5, right: 5, top: 8, bottom: 8 };
    const closes = points.map((point) => point.close).filter((value): value is number => typeof value === "number");
    if (closes.length < 2) return null;
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const span = max - min || Math.max(max * 0.02, 1);
    const x = (index: number) => inset.left + (index / Math.max(points.length - 1, 1)) * (width - inset.left - inset.right);
    const y = (value: number) => inset.top + (1 - (value - min) / span) * (height - inset.top - inset.bottom);
    return { width, height, points: points.map((point, index) => ({ point, x: x(index), y: y(point.close ?? min) })) };
  }, [points]);
  const evidence = formal?.technicalEvidence ?? null;
  const screener = preview?.screener ?? null;
  const statusRows = [
    { label: "中長趨勢", value: translateState(evidence?.technicalState ?? screener?.structureState) },
    { label: "均線結構", value: translateState(formal?.ma20State ?? screener?.movingAverageAlignment) },
  ];

  return <section className="tp-overview-v1-dashboard-card tp-overview-v1-mini-technical" aria-labelledby="stock-overview-mini-technical-title">
    <div className="tp-overview-v1-dashboard-card-heading">
      <div><h2 id="stock-overview-mini-technical-title">技術趨勢</h2><span>中長期價格方向</span></div>
      <span className="tp-overview-v1-dashboard-card-kicker">正式行情</span>
    </div>
    {historyState.status === "AVAILABLE" && chart ? <div className="tp-overview-v1-mini-chart-wrap">
      <svg className="tp-overview-v1-mini-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`${symbol} 中長期股價趨勢`}>
        <line x1="5" x2="415" y1="8" y2="8" className="tp-overview-v1-mini-gridline" />
        <line x1="5" x2="415" y1="56" y2="56" className="tp-overview-v1-mini-gridline" />
        <line x1="5" x2="415" y1="104" y2="104" className="tp-overview-v1-mini-gridline" />
        <polyline points={chart.points.map(({ x, y }) => `${x},${y}`).join(" ")} className="tp-overview-v1-mini-line" fill="none" />
      </svg>
      <div className="tp-overview-v1-mini-chart-labels"><span>{formatDate(points[0]?.tradingDate)}</span><span>{formatDate(points.at(-1)?.tradingDate)}</span></div>
    </div> : <div className="tp-overview-v1-mini-chart-empty">中長期股價趨勢尚未提供</div>}
    <div className="tp-overview-v1-mini-status-list">{statusRows.map((row) => <p key={row.label}><span>● {row.label}</span><strong>{row.value}</strong></p>)}</div>
    <button type="button" className="tp-overview-v1-dashboard-link" onClick={onOpenTechnical}>查看詳細技術分析 ➔</button>
  </section>;
}

function ChipDashboard({ preview, onOpenChip }: { preview: StockView | null; onOpenChip: () => void }) {
  const screener = preview?.screener ?? null;
  const largeHolderChange = screener?.largeHolder1000WeeklyChangePp;
  const largeHolderText = typeof largeHolderChange === "number"
    ? `千張大戶近週${largeHolderChange >= 0 ? "增加" : "減少"} ${Math.abs(largeHolderChange).toFixed(2)} 個百分點`
    : EMPTY_VALUE;
  const institutionalParts = [
    typeof screener?.foreignBuyStreakDays === "number" ? `外資連續買超 ${screener.foreignBuyStreakDays} 日` : null,
    typeof screener?.trustBuyStreakDays === "number" ? `投信連續買超 ${screener.trustBuyStreakDays} 日` : null,
  ].filter((value): value is string => Boolean(value));
  const institutionalText = institutionalParts.length
    ? institutionalParts.join("；")
    : typeof screener?.institutionsInSync === "boolean"
      ? screener.institutionsInSync ? "外資與投信方向同步" : "外資與投信方向未同步"
      : EMPTY_VALUE;
  const rows = [
    { label: "大戶動向", value: largeHolderText },
    { label: "法人態度", value: institutionalText },
  ];

  return <section className="tp-overview-v1-dashboard-card tp-overview-v1-chip-dashboard" aria-labelledby="stock-overview-chip-dashboard-title">
    <div className="tp-overview-v1-dashboard-card-heading">
      <div><h2 id="stock-overview-chip-dashboard-title">波段籌碼</h2><span>法人與大戶方向</span></div>
      <span className="tp-overview-v1-dashboard-card-kicker">正式籌碼</span>
    </div>
    <div className="tp-overview-v1-chip-status-list">{rows.map((row) => <p key={row.label}><span>● {row.label}</span><strong>{row.value}</strong></p>)}</div>
    <button type="button" className="tp-overview-v1-dashboard-link" onClick={onOpenChip}>查看詳細籌碼進出 ➔</button>
  </section>;
}

function SignalOverview({ preview, formal }: { preview: StockView | null; formal: StockApiItem | null }) {
  const signals = [
    preview?.technicalSubtype ? { label: "技術型態", value: translateState(preview.technicalSubtype) } : null,
    preview?.volumeStatus ? { label: "成交量狀態", value: translateState(preview.volumeStatus) } : null,
    formal?.trackingReason ? { label: "訊號可用性", value: translateReason(formal.trackingReason) } : null,
  ].filter((item): item is { label: string; value: string } => Boolean(item));

  return <section className="tp-overview-v1-section tp-overview-v1-signals" aria-labelledby="stock-overview-signals-title">
    <SectionHeading title="近期訊號" note="只呈現已由後端提供的狀態" />
    {signals.length ? <div className="tp-overview-v1-signal-grid">{signals.slice(0, 3).map((signal) => <div className="tp-overview-v1-signal" key={signal.label}><span>{signal.label}</span><strong>{signal.value}</strong></div>)}</div> : <Missing title="近期訊號尚未提供" description="目前沒有可供此頁呈現的正式訊號摘要。" />}
  </section>;
}

function PriceChart({ symbol, historyState }: { symbol: string; historyState: HistoryState }) {
  const [period, setPeriod] = useState<Period>("3M");
  const [showMa20, setShowMa20] = useState(false);
  const [activePoint, setActivePoint] = useState<StockHistoryPoint | null>(null);
  const state = historyState;

  const points = useMemo(() => periodItems(state.data, period), [period, state.data]);
  const latest = points.at(-1) ?? null;
  const selected = activePoint && points.some((point) => point.tradingDate === activePoint.tradingDate) ? activePoint : latest;
  const chart = useMemo(() => {
    if (!points.length) return null;
    const width = 720;
    const height = 250;
    const left = 16;
    const right = 16;
    const top = 18;
    const bottom = 30;
    const closes = points.map((point) => point.close).filter((value): value is number => typeof value === "number");
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const span = max - min || Math.max(max * 0.02, 1);
    const x = (index: number) => left + (index / Math.max(points.length - 1, 1)) * (width - left - right);
    const y = (value: number) => top + (1 - (value - min) / span) * (height - top - bottom);
    return { width, height, points: points.map((point, index) => ({ point, x: x(index), y: y(point.close ?? min) })), min, max };
  }, [points]);

  return <section className="tp-overview-v1-section tp-overview-v1-price" aria-labelledby="stock-overview-price-title">
    <SectionHeading title="股價走勢" note={latest ? `最新交易日 ${formatDate(latest.tradingDate)}` : "資料待補"} action={<div className="tp-overview-v1-periods" role="group" aria-label="股價期間">{PERIODS.map((item) => <button key={item.id} type="button" className={period === item.id ? "is-active" : ""} onClick={() => { setPeriod(item.id); setActivePoint(null); }}>{item.label}</button>)}<button type="button" className={showMa20 ? "is-active" : ""} aria-pressed={showMa20} aria-label="切換 MA20" onClick={() => setShowMa20((current) => !current)}>MA20 <small>待正式序列</small></button></div>} />
    {state.status === "LOADING" && <Missing title="正在讀取歷史收盤資料" description="只讀取正式歷史行情，不使用示範資料或前填值。" />}
    {state.status === "UNAVAILABLE" && <Missing title="歷史收盤資料尚未提供" description="目前沒有可用的正式歷史行情資料。" />}
    {state.status === "ERROR" && <Missing title="歷史收盤資料讀取失敗" description={state.error ?? "正式資料端點暫時無法回應。"} />}
    {state.status === "EMPTY" && <Missing title="此期間沒有可用的歷史收盤資料" description={state.data?.availabilityReason ?? "資料端點沒有回傳可接受的觀測值。"} />}
    {state.status === "AVAILABLE" && chart ? <>
      <div className="tp-overview-v1-chart-wrap" data-chart-status="real-observed-close">
        <svg className="tp-overview-v1-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`${symbol} ${period} 實際收盤價走勢`}>
          <line x1="16" x2="704" y1="18" y2="18" className="tp-overview-v1-gridline" />
          <line x1="16" x2="704" y1="128" y2="128" className="tp-overview-v1-gridline" />
          <line x1="16" x2="704" y1="220" y2="220" className="tp-overview-v1-gridline" />
          <polyline points={chart.points.map(({ x, y }) => `${x},${y}`).join(" ")} className="tp-overview-v1-line" fill="none" />
          {chart.points.map(({ point, x, y }) => <circle key={point.tradingDate} cx={x} cy={y} r="4" className="tp-overview-v1-point" tabIndex={0} onMouseEnter={() => setActivePoint(point)} onFocus={() => setActivePoint(point)} onMouseLeave={() => setActivePoint(null)} onBlur={() => setActivePoint(null)}><title>{`${point.tradingDate} 收盤 ${formatNumber(point.close)}`}</title></circle>)}
        </svg>
        <div className="tp-overview-v1-chart-labels"><span>{formatDate(points[0]?.tradingDate)}</span><span>{formatDate(points.at(-1)?.tradingDate)}</span></div>
        {selected ? <div className="tp-overview-v1-tooltip" data-tooltip-date={selected.tradingDate}><span>{formatDate(selected.tradingDate)}</span><strong>{formatNumber(selected.close)}</strong><small>收盤價</small></div> : null}
      </div>
      <div className="tp-overview-v1-chart-meta"><span>已回傳 {points.length} 個實際交易日</span><span>原始收盤價，未套用除權息調整</span>{showMa20 ? <span>正式 MA20 歷史序列尚未發布，未繪製均線</span> : null}{state.data?.hasMore ? <span>結果受端點上限限制</span> : null}</div>
    </> : null}
  </section>;
}

function TechnicalSummary({ formal, preview, onOpenTechnical }: { formal: StockApiItem | null; preview: StockView | null; onOpenTechnical: () => void }) {
  const evidence = formal?.technicalEvidence ?? null;
  const screener = preview?.screener ?? null;
  const rows = [
    { label: "月線位置", value: evidence?.technicalState ?? screener?.structureState, detail: evidence ? `MA20 ${formatNumber(evidence.ma20)} · MA60 ${formatNumber(evidence.ma60)}` : null },
    { label: "均線結構", value: formal?.ma20State ?? screener?.movingAverageAlignment, detail: screener?.ma20SlopePct === null || screener?.ma20SlopePct === undefined ? null : `MA20 斜率 ${formatPercent(screener.ma20SlopePct)}` },
    { label: "相對大盤強弱", value: screener?.rsState, detail: screener ? `5日 ${formatPercent(screener.rs5Pct)} · 20日 ${formatPercent(screener.rs20Pct)}` : null },
    { label: "成交量變化", value: preview?.volumeStatus ?? screener?.volumeStatus, detail: screener?.volumeRatio === null || screener?.volumeRatio === undefined ? null : `量比 ${formatNumber(screener.volumeRatio, 2)}` },
  ];
  return <section className="tp-overview-v1-section tp-overview-v1-technical" aria-labelledby="stock-overview-technical-title">
    <SectionHeading title="技術狀態" note="重用後端已發布欄位" action={<button type="button" className="tp-overview-v1-link" onClick={onOpenTechnical}>查看技術分析 →</button>} />
    <div className="tp-overview-v1-technical-grid">{rows.map((row) => <div className="tp-overview-v1-technical-card" key={row.label}><span>{row.label}</span><strong>{translateState(row.value)}</strong><small>{row.detail ?? "狀態由後端提供；未在瀏覽器重新計算。"}</small></div>)}</div>
  </section>;
}

function TopicsSummary({ topics, onOpenTopics }: { topics: OverviewTopic[]; onOpenTopics: () => void }) {
  return <section className="tp-overview-v1-section tp-overview-v1-topics" aria-labelledby="stock-overview-topics-title">
    <SectionHeading title="正式題材概況" note="只顯示目前正式題材權威關聯" action={<button type="button" className="tp-overview-v1-link" onClick={onOpenTopics}>查看全部 →</button>} />
    {topics.length ? <div className="tp-overview-v1-topic-list">{topics.slice(0, 6).map((topic) => topic.href ? <Link href={topic.href} key={`${topic.name}-${topic.role}`}><strong>{topic.name}</strong><span>{topic.role ?? "正式關聯"}</span></Link> : <div key={`${topic.name}-${topic.role}`}><strong>{topic.name}</strong><span>{topic.role ?? "正式關聯"}</span></div>)}</div> : <Missing title="正式題材資料尚未提供" description="此區不使用 AI 推導或研究建議補入正式題材。" />}
  </section>;
}

function InstitutionalSummary({ preview }: { preview: StockView | null }) {
  const screener = preview?.screener ?? null;
  const values = [
    { label: "外資連續買超", value: typeof screener?.foreignBuyStreakDays === "number" ? `${screener.foreignBuyStreakDays} 日` : null },
    { label: "投信連續買超", value: typeof screener?.trustBuyStreakDays === "number" ? `${screener.trustBuyStreakDays} 日` : null },
    { label: "法人同步狀態", value: typeof screener?.institutionsInSync === "boolean" ? (screener.institutionsInSync ? "同步" : "未同步") : null },
    { label: "資料日期", value: screener?.institutionalAsOf ?? null },
  ].filter((item): item is { label: string; value: string } => Boolean(item.value));
  return <section className="tp-overview-v1-section tp-overview-v1-institutional" aria-labelledby="stock-overview-institutional-title">
    <SectionHeading title="法人摘要" note="不以缺資料推導法人方向" />
    {values.length ? <div className="tp-overview-v1-institutional-grid">{values.map((item) => <div key={item.label}><span>{item.label}</span><strong>{item.value}</strong></div>)}</div> : <Missing title="法人摘要尚未提供" description="目前沒有可供此頁呈現的正式個股法人資料，暫不顯示推測數字。" />}
  </section>;
}

export function StockOverviewV1({ symbol, formal, preview, research, technical, topics, onOpenTechnical, onOpenChip, onOpenTopics }: StockOverviewV1Props) {
  const historyState = useHistoryData(symbol, formal?.market ?? null);
  return <div className="tp-overview-v1" data-overview-version="v1" data-technical-publication={technical?.publicationState ?? "UNAVAILABLE"}>
    <div className="tp-overview-v1-dashboard-matrix">
      <CompanyIdentityBoard symbol={symbol} research={research} topics={topics} />
      <div className="tp-overview-v1-dashboard-rail">
        <MiniTechnicalDashboard formal={formal} preview={preview} symbol={symbol} historyState={historyState} onOpenTechnical={onOpenTechnical} />
        <ChipDashboard preview={preview} onOpenChip={onOpenChip} />
      </div>
    </div>
  </div>;
}
