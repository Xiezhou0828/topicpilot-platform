"use client";

import Link from "next/link";
import "./today-market-polish.css";
import TodayMarketLoadingStage from "./TodayMarketLoadingStage";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  CalendarDays,
  CalendarRange,
  ChevronRight,
  Coins,
  Info,
  Landmark,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useState } from "react";
import TopicCalendarModal, { prefetchTopicCalendar } from "./TopicCalendarModal";
import { useMainlineEnrichment, type MainlineTopicEnrichment } from "../../lib/mainline-enrichment";
import {
  useTodayMainlines,
  type TodayMarketOverviewResource,
  type TodayOpportunityResource,
  type TodayRotationResource,
  type TodaySectionState,
} from "../../lib/today-mainlines";
import {
  formatMarketAsOf,
  formatMarketDate,
  formatMarketDistributionLabel,
  formatInstitutionalAmount,
  institutionalAmountValue,
  indexPointTone,
  formatMarketNumber,
  formatMarketPercent as formatMarketPercentValue,
  formatSignedMarketNumber,
  formatTurnoverHundredMillion,
  formatTurnoverHundredMillionValue,
  marketDistribution,
  marketDistributionDisplayMeta,
  marketFactIsAvailable,
  marketIndices,
  marketTurnover,
  publicHomeQualityNotes,
} from "../../lib/today-market-fields";
import { commercialStateLabel } from "../../lib/commercial-state.mjs";
import { Card, GradeChip, PageContainer } from "./V2Foundation";

function formatMarketPercent(value: unknown): string {
  return formatMarketPercentValue(typeof value === "number" ? value : null);
}

type TodayDisclosureResource = {
  state: TodaySectionState;
  dataDate: string | null;
  generatedAt: string | null;
  latestSnapshotTime: string | null;
  asOf: string | null;
  source: string | null;
  temporarySections: string[];
  missingSections: string[];
  qualityNotes: string[];
  sectionStatus?: { status: string; dataDate: string | null; asOf: string | null; source?: string | null } | null;
};

function stateLabel(state: TodaySectionState | "LOADING"): string {
  return {
    LOADING: "讀取中",
    FORMAL: "已發布",
    TEMPORARY: "暫時資料",
    PREVIEW: "預覽資料",
    UNAVAILABLE: "尚未提供",
    ERROR: "讀取失敗",
    EMPTY: "目前沒有結果",
    PARTIAL: "部分資料",
    STALE: "資料日期較早",
    NOT_APPLICABLE: "不適用",
  }[state] ?? commercialStateLabel(state);
}

function MainlinesState({ loading, state, reason, dataDate, section }: { loading: boolean; state: TodaySectionState; reason: string | null; dataDate: string | null; section: string }) {
  const effectiveState = loading ? "LOADING" : state;
  const isError = effectiveState === "ERROR";
  return <div className={`tp-home-mainlines-state tp-home-mainlines-state--${effectiveState.toLowerCase()}`} role={isError ? "alert" : "status"}><span className="tp-data-state">{stateLabel(effectiveState)}</span><p>{loading ? `正在讀取${section}。` : reason ?? `${section}目前尚未提供。`}</p>{dataDate && <small>資料日：{formatMarketDate(dataDate)}</small>}</div>;
}

function friendlySourceName(value: string | null): string {
  if (!value) return "尚未提供";
  const normalized = value.trim().toUpperCase();
  if (normalized.includes("TWSE")) return "TWSE 正式來源";
  if (normalized.includes("TPEX")) return "TPEx 正式來源";
  if (normalized.includes("HOME") || normalized.includes("POSTGRES")) return "TopicPilot 正式資料來源";
  return "正式資料來源";
}

function CompactDisclosure({ loading, resource, sectionKey, sectionLabel }: { loading: boolean; resource: TodayDisclosureResource; sectionKey: string; sectionLabel: string }) {
  const effectiveState = loading ? "LOADING" : resource.state;
  const notes = [resource.temporarySections.includes(sectionKey) ? `${sectionLabel}目前為暫時資料。` : null, resource.missingSections.includes(sectionKey) ? `${sectionLabel}目前尚未完成發布。` : null, ...publicHomeQualityNotes(resource.qualityNotes).map((note) => `資料提示：${note}`)].filter((value): value is string => Boolean(value));
  return <details className="tp-home-compact-disclosure"><summary><Info size={13} aria-hidden="true" /><span>{resource.asOf ? `資料截至 ${formatMarketAsOf(resource.asOf)}` : "資料截至尚未提供"}</span><span>{stateLabel(effectiveState)}</span></summary><div className="tp-home-compact-disclosure-body"><span>發布狀態：{resource.sectionStatus?.status ?? (effectiveState === "FORMAL" ? "AVAILABLE" : "尚未提供")}</span><span>來源：{friendlySourceName(resource.sectionStatus?.source ?? resource.source)}</span>{notes.map((note) => <span key={note}>{note}</span>)}</div></details>;
}

function SectionHeading({ id, eyebrow, title, description, link, trailing }: { id?: string; eyebrow?: string; title: string; description?: string; link?: { label: string; href: string }; trailing?: React.ReactNode }) {
  return <div className="tp-home-section-heading"><div>{eyebrow && <p className="tp-overline">{eyebrow}</p>}<h2 id={id}>{title}</h2>{description && <p>{description}</p>}</div>{(trailing || link) && <div className="tp-home-section-heading-actions">{trailing}{link && <Link className="tp-home-section-link" href={link.href}>{link.label}<ChevronRight size={16} aria-hidden="true" /></Link>}</div>}</div>;
}

function DatePanel({ dataDate, updatedAt }: { dataDate: string | null; updatedAt: string | null }) {
  return <div className="tp-home-date-panel"><CalendarDays size={22} aria-hidden="true" /><div><strong>{dataDate ? `${formatMarketDate(dataDate)}（收盤）` : "資料日尚未提供"}</strong><span>收盤後 · 資料更新時間：{updatedAt ? formatMarketAsOf(updatedAt) : "尚未提供"}</span></div><Info size={18} aria-hidden="true" /></div>;
}

function IndexFactCard({ label, market, value, open, high, low, previousClose, change, changePct, status }: { label: string; market: string; value: number | null; open?: number | null; high?: number | null; low?: number | null; previousClose?: number | null; change: number | null; changePct: number | null; status: string }) {
  const available = marketFactIsAvailable(status, value);
  const ohlcAvailable = available && [open, high, low].every((item) => typeof item === "number" && Number.isFinite(item));
  const direction = typeof change === "number" && change > 0 ? "up" : typeof change === "number" && change < 0 ? "down" : "flat";
  const highTone = indexPointTone(high, previousClose);
  const lowTone = indexPointTone(low, previousClose);
  const rangePct = ohlcAvailable && typeof value === "number" && typeof high === "number" && typeof low === "number" && high > low
    ? Math.max(0, Math.min(100, ((value - low) / (high - low)) * 100))
    : null;
  const rangeZone = rangePct === null ? null : rangePct >= 67 ? "收在日內高檔" : rangePct <= 33 ? "收在日內低檔" : "收在日內中段";
  return <article data-market={market} className={`tp-home-target-fact-card tp-home-target-index-card tp-home-target-${direction}${ohlcAvailable ? "" : " tp-home-target-index-card--compact"}`}><div className="tp-home-target-card-title"><strong>{label}</strong>{rangeZone && <span className="tp-home-index-zone">{rangeZone}</span>}</div><strong className="tp-home-target-index-value">{available ? formatMarketNumber(value) : "尚未提供"}</strong><span className="tp-home-target-index-change" aria-label={available && change !== null ? `漲跌 ${formatSignedMarketNumber(change)} 點${changePct !== null ? `，${formatMarketPercent(changePct)}` : ""}` : "漲跌點尚未提供"}>{available && change !== null ? `${change > 0 ? "▲" : change < 0 ? "▼" : "—"} ${formatSignedMarketNumber(change)} 點` : "漲跌點尚未提供"}{available && changePct !== null && ` · ${formatMarketPercent(changePct)}`}</span>{rangePct !== null && <div className="tp-home-index-range" title={`日內區間 ${formatMarketNumber(low)} – ${formatMarketNumber(high)}，收盤位於 ${Math.round(rangePct)}%`} aria-hidden="true"><span className="tp-home-index-range-track"><i style={{ left: `${rangePct.toFixed(1)}%` }} /></span></div>}{ohlcAvailable && <div className="tp-home-target-index-stats" aria-label={`${label}日內 OHLC`}><div><span>開盤</span><strong>{formatMarketNumber(open)}</strong></div><div><span>最高</span><strong className={highTone}>{formatMarketNumber(high)}</strong></div><div><span>最低</span><strong className={lowTone}>{formatMarketNumber(low)}</strong></div></div>}</article>;
}

function TurnoverFactCard({ overview }: { overview: NonNullable<TodayMarketOverviewResource["data"]> }) {
  const turnoverByMarket = new Map(marketTurnover(overview).map((fact) => [fact.market, fact]));
  const total = turnoverByMarket.get("TOTAL");
  const comparison = total?.previousSession;
  const comparisonAvailable = comparison?.status === "AVAILABLE";
  const comparisonTone = typeof comparison?.absoluteChange === "number" && comparison.absoluteChange > 0 ? "is-up" : typeof comparison?.absoluteChange === "number" && comparison.absoluteChange < 0 ? "is-down" : "is-flat";
  const volumePace = comparisonAvailable && typeof comparison?.changePct === "number"
    ? comparison.changePct >= 5 ? { label: "放量", tone: "up" } : comparison.changePct <= -5 ? { label: "量縮", tone: "down" } : { label: "量平", tone: "flat" }
    : null;
  return <article className="tp-home-target-fact-card tp-home-target-turnover-card"><div className="tp-home-target-card-title"><strong>成交金額</strong><span>{volumePace && <b className="tp-home-volume-pace" data-tone={volumePace.tone}>{volumePace.label}</b>}<Coins size={16} aria-hidden="true" /> 新台幣</span></div><div className="tp-home-target-turnover-main"><strong>{total ? formatTurnoverHundredMillion(total) : "尚未提供"}</strong><span>總成交金額</span></div><div className="tp-home-target-turnover-rows"><div><span>上市</span><strong>{turnoverByMarket.get("TPE") ? formatTurnoverHundredMillion(turnoverByMarket.get("TPE")!) : "尚未提供"}</strong></div><div><span>上櫃</span><strong>{turnoverByMarket.get("TWO") ? formatTurnoverHundredMillion(turnoverByMarket.get("TWO")!) : "尚未提供"}</strong></div></div><div className={`tp-home-target-turnover-compare ${comparisonAvailable ? comparisonTone : "is-unavailable"}`} aria-label="較前一交易日成交金額變化"><span>較前一交易日</span><strong>{comparisonAvailable ? formatTurnoverHundredMillionValue(comparison.absoluteChange, comparison.currency, comparison.unit, comparison.status) : "尚未提供"}</strong><b>{comparisonAvailable && typeof comparison.changePct === "number" ? `${comparison.changePct > 0 ? "+" : ""}${comparison.changePct.toFixed(2)}%` : "百分比尚未提供"}</b><small>{comparisonAvailable ? `前一交易日總成交 ${formatTurnoverHundredMillionValue(comparison.value, comparison.currency, comparison.unit, comparison.status)} · ${formatMarketDate(comparison.tradingDate)}` : "前一交易日正式成交金額尚未提供"}</small></div></article>;
}

function InstitutionalFactCard({ overview }: { overview: NonNullable<TodayMarketOverviewResource["data"]> }) {
  const flow = overview.institutionFlows;
  const values = flow?.aggregate;
  const rows = [["外資", values?.foreign?.net], ["投信", values?.investmentTrust?.net], ["自營商", values?.dealer?.net], ["三大法人合計", values?.total?.net]] as const;
  const combinedAvailable = flow?.status === "AVAILABLE" && Boolean(values);
  const numericValue = institutionalAmountValue;
  const valueTone = (value: unknown): string => {
    if (!combinedAvailable) return "is-unavailable";
    const numeric = numericValue(value);
    return numeric === null ? "is-unavailable" : numeric > 0 ? "is-up" : numeric < 0 ? "is-down" : "is-flat";
  };
  return <article className="tp-home-target-fact-card tp-home-target-institution-card"><div className="tp-home-target-card-title"><strong>三大法人買賣超</strong><Landmark size={22} aria-hidden="true" /></div><div className="tp-home-target-institution-rows">{rows.map(([label, value]) => <div key={label}><span>{label}</span><strong className={valueTone(value)}>{combinedAvailable ? formatInstitutionalAmount(numericValue(value)) : "尚未提供"}</strong></div>)}</div>{combinedAvailable ? <small className="tp-home-target-flow-meta">上市＋上櫃合計 · {flow?.unit ?? "TWD"} · 資料日 {formatMarketDate(flow?.asOfDate)}</small> : <small className="tp-home-target-unavailable-note">正式法人資料尚未提供，不以單一市場或 0 代替。</small>}</article>;
}

function DistributionCard({ overview }: { overview: NonNullable<TodayMarketOverviewResource["data"]> }) {
  const distribution = marketDistribution(overview);
  const available = distribution?.status === "AVAILABLE" && distribution.eligible > 0;
  const displayMeta = marketDistributionDisplayMeta(distribution);
  const maxPercentage = available ? Math.max(...(distribution.buckets ?? []).map((bucket) => bucket.percentage ?? 0), 1) : 1;
  return <article aria-label="漲跌幅分布與市場廣度" className="tp-home-target-distribution-card"><div className="tp-home-target-subheading"><h3>{displayMeta.title}</h3></div>{available ? <div className="tp-home-target-bars">{(distribution.buckets ?? []).map((bucket) => <div className="tp-home-target-bar-item" data-empty={bucket.count === 0 ? "true" : undefined} key={bucket.key}><strong className="tp-home-target-bar-count">{formatMarketNumber(bucket.count)}</strong><i aria-hidden="true" style={{ height: `${bucket.count === 0 ? 2 : Math.max(6, Math.round(((bucket.percentage ?? 0) / maxPercentage) * 96))}px` }} /><span className="tp-home-target-bar-label" title={bucket.label}>{formatMarketDistributionLabel(bucket.key, bucket.label)}</span></div>)}</div> : <div className="tp-home-target-empty">正式漲跌幅分布目前尚未提供。</div>}</article>;
}

function PartialMarketBreadth({ overview }: { overview: NonNullable<TodayMarketOverviewResource["data"]> }) {
  if (overview.marketHealth?.status !== "PARTIAL") return null;
  return <div className="tp-home-target-turnover-rows" aria-label="上市與上櫃廣度明細">
    {([["TPE", "上市"], ["TWO", "上櫃"]] as const).map(([market, label]) => {
      const row = overview.breadth?.find((entry) => entry.market === market);
      const available = row && row.coverage?.status !== "UNAVAILABLE"
        && [row.advance, row.decline, row.flat].some((count) => typeof count === "number" && Number.isFinite(count));
      return <div key={market} data-market-breadth={market}>
        <span>{label}</span>
        <strong>{available ? `上漲 ${row.advance ?? "尚未提供"}／下跌 ${row.decline ?? "尚未提供"}／平盤 ${row.flat ?? "尚未提供"}` : "廣度尚未提供"}</strong>
      </div>;
    })}
  </div>;
}


function BreadthCard({ overview }: { overview: NonNullable<TodayMarketOverviewResource["data"]> }) {
  const health = overview.marketHealth;
  const advance = health && health.advance;
  const decline = health && health.decline;
  const flat = health && health.flat;
  const total = typeof health?.breadthEligible === "number" ? health.breadthEligible : typeof advance === "number" && typeof decline === "number" && typeof flat === "number" ? advance + decline + flat : null;
  const hasRatio = typeof advance === "number" && typeof decline === "number" && typeof flat === "number" && total !== null && total > 0;
  return <article className="tp-home-target-breadth-card"><div className="tp-home-target-subheading"><h3>市場廣度</h3></div>{hasRatio && <div className="tp-home-breadth-ratio-bar" aria-hidden="true"><i data-tone="up" style={{ width: `${(advance / total) * 100}%` }} /><i data-tone="flat" style={{ width: `${(flat / total) * 100}%` }} /><i data-tone="down" style={{ width: `${(decline / total) * 100}%` }} /></div>}<div className="tp-home-target-breadth-rows"><div className="up"><ArrowUp size={18} aria-hidden="true" /><span>上漲家數</span><strong>{advance ?? "尚未提供"}</strong></div><div className="down"><ArrowDown size={18} aria-hidden="true" /><span>下跌家數</span><strong>{decline ?? "尚未提供"}</strong></div><div><span className="tp-home-target-flat-mark">—</span><span>平盤家數</span><strong>{flat ?? "尚未提供"}</strong></div><div className="tp-home-target-breadth-total"><span aria-hidden="true">Σ</span><span>總家數</span><strong>{total ?? "尚未提供"}</strong></div></div><PartialMarketBreadth overview={overview} /></article>;
}

function MarketOverviewCard({ loading, resource, refresh }: { loading: boolean; resource: TodayMarketOverviewResource; refresh: () => void }) {
  const overview = resource.data;
  const indices = overview ? marketIndices(overview) : [];
  const showStatusBanner = resource.state !== "FORMAL" && resource.state !== "PARTIAL";
 return <Card className="tp-home-overview-card tp-home-target-overview-card"><div className="tp-home-target-overview-heading"><SectionHeading id="market-overview-title" title="市場概況" description="掌握今日台股整體表現，快速了解市場強弱與資金動向。" /><div className="tp-home-overview-actions">{overview && <DatePanel dataDate={overview.dataDate} updatedAt={overview.updatedAt} />}<button type="button" className="tp-home-target-outline-button" onClick={refresh} disabled={loading}><RefreshCw size={15} aria-hidden="true" />{loading ? "更新中" : "重新整理"}</button></div></div>{loading || resource.state === "UNAVAILABLE" || resource.state === "ERROR" ? <MainlinesState loading={loading} state={resource.state} reason={resource.reason} dataDate={resource.dataDate} section="市場概況" /> : overview ? <>{showStatusBanner && <MainlinesState loading={false} state={resource.state} reason={resource.reason} dataDate={resource.dataDate} section="市場概況" />}<div className="tp-home-target-top-grid"><IndexFactCard label="加權指數 (TPE)" {...(indices.find((index) => index.market === "TPE") ?? { value: null, change: null, changePct: null, status: "UNAVAILABLE" })} market="TPE" /><IndexFactCard label="櫃買指數 (TWO)" {...(indices.find((index) => index.market === "TWO") ?? { value: null, change: null, changePct: null, status: "UNAVAILABLE" })} market="TWO" /><TurnoverFactCard overview={overview} /><InstitutionalFactCard overview={overview} /></div><div className="tp-home-target-bottom-grid"><DistributionCard overview={overview} /><BreadthCard overview={overview} /></div></> : <MainlinesState loading={false} state="UNAVAILABLE" reason="市場資料尚未完整。" dataDate={resource.dataDate} section="市場概況" />}<CompactDisclosure loading={loading} resource={resource} sectionKey="marketOverview" sectionLabel="市場概況" /></Card>;
}

function signalFamilyLabel(family: string | null | undefined): string {
  switch (family) {
    case "INDEX_STRUCTURE": return "指數結構";
    case "MARKET_BREADTH": return "市場廣度";
    case "TOPIC_BREADTH_STRUCTURE": return "題材結構";
    case "MARKET_PARTICIPATION": return "量價動能";
    case "INSTITUTIONAL_STRUCTURE": return "法人籌碼";
    default: return "市場結構";
  }
}

function signalDirectionLabel(direction: string | null | undefined): string | null {
  const normalized = direction?.toLowerCase().trim() ?? "";
  if (normalized.startsWith("bull")) return "偏多觀察";
  if (normalized.startsWith("bear")) return "偏空警示";
  if (normalized.includes("neutral") || normalized.includes("watch")) return "中性觀察";
  return null;
}

function signalStatusLabel(status: string): string {
  switch (status) {
    case "ACTIVE": return "今日觸發";
    case "INACTIVE": return "未觸發";
    default: return "資料待補";
  }
}

function signalReasonLabel(code: string): string {
  switch (code) {
    case "ACTIVE_CONDITION_MET": return "已達觸發門檻";
    case "CONDITION_NOT_MET": return "今日未達門檻";
    case "FORMAL_DATA_INSUFFICIENT": return "相關市場資料待補齊";
    default: return "尚未完成當日判讀";
  }
}

function signalFrequencyBandLabel(band: string | null | undefined): string | null {
  switch (band) {
    case "LOW": return "罕見";
    case "NORMAL": return "常見";
    case "HIGH": return "偏高";
    case "VERY_HIGH": return "頻繁";
    default: return null;
  }
}

function MarketSignalCards({ loading, resource }: { loading: boolean; resource: ReturnType<typeof useTodayMainlines>["resource"]["dailyFocus"] }) {
  const data = resource.data;
  const allSignals = resource.data?.signals ?? [];
  const signals = allSignals.filter((signal) => signal.isActive === true && signal.signalStatus === "ACTIVE");
  const [showCatalog, setShowCatalog] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE" | "NOT_EVALUABLE">("ALL");
  const [signalPage, setSignalPage] = useState(0);
  const pageSize = 5;
  const pageCount = Math.max(1, Math.ceil(signals.length / pageSize));
  const safePage = Math.min(signalPage, pageCount - 1);
  const visibleSignals = signals.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const catalogSignals = (data?.signalCatalog ?? []).map((catalog) => ({
    catalog,
    current: allSignals.find((signal) => (signal.signalId ?? signal.key) === (catalog.signalId ?? catalog.key)),
  }));
  const catalogCounts = {
    ALL: catalogSignals.length,
    ACTIVE: catalogSignals.filter(({ current }) => current?.signalStatus === "ACTIVE" && current.isActive === true).length,
    INACTIVE: catalogSignals.filter(({ current }) => current?.signalStatus === "INACTIVE").length,
    NOT_EVALUABLE: catalogSignals.filter(({ current }) => (current?.signalStatus ?? "NOT_EVALUABLE") === "NOT_EVALUABLE").length,
  };
  // Group published states for display only; never reorder or derive formal market scores.
  const activeCatalog = catalogSignals.filter(({ current }) => current?.signalStatus === "ACTIVE" && current.isActive === true);
  const inactiveCatalog = catalogSignals.filter(({ current }) => current?.signalStatus === "INACTIVE");
  const remainingCatalog = catalogSignals.filter(({ current }) =>
    current?.signalStatus !== "INACTIVE" && !(current?.signalStatus === "ACTIVE" && current.isActive === true),
  );
  const filteredCatalog = catalogFilter === "ACTIVE" ? activeCatalog
    : catalogFilter === "INACTIVE" ? inactiveCatalog
      : catalogFilter === "NOT_EVALUABLE"
        ? remainingCatalog.filter(({ current }) => (current?.signalStatus ?? "NOT_EVALUABLE") === "NOT_EVALUABLE")
        : [...activeCatalog, ...inactiveCatalog, ...remainingCatalog];
  const signalReasonCode = (signal: (typeof allSignals)[number] | undefined): string => {
    if (!signal) return "CATALOG_STATUS_NOT_EVALUATED";
    if (signal.signalStatus === "ACTIVE") return "ACTIVE_CONDITION_MET";
    if (signal.signalStatus === "NOT_EVALUABLE") return "FORMAL_DATA_INSUFFICIENT";
    return "CONDITION_NOT_MET";
  };
  // Keep the formal daily-focus fields explicit for the data-owned empty state: data.headline and (data.bullets ?? []).map(...).
  const temporalLabel = (signal: (typeof signals)[number]): string => signal.signalTemporalStatus === "NEW"
    ? "NEW"
    : signal.signalTemporalStatus === "PERSISTING" && signal.streakDays
      ? `延續第 ${signal.streakDays} 日`
      : signal.signalTemporalStatus === "INSUFFICIENT_HISTORY" ? "歷史資料不足" : "今日啟動";
  const catalogTemporalLabel = (signal: (typeof allSignals)[number] | undefined): string => {
    if (!signal || signal.signalStatus === "NOT_EVALUABLE") return "待資料補齊";
    if (signal.signalStatus !== "ACTIVE") return "今日未觸發";
    if (signal.signalTemporalStatus === "NEW") return "今日新觸發";
    if (signal.signalTemporalStatus === "PERSISTING" && signal.streakDays) return `連續第 ${signal.streakDays} 個交易日`;
    if (signal.signalTemporalStatus === "INSUFFICIENT_HISTORY") return "今日觸發（歷史累積中）";
    return "今日啟動";
  };
  const catalogFrequencyLabel = (occurrenceDays20d: number | null | undefined, frequencyBand: string | null | undefined): string => {
    const bandLabel = signalFrequencyBandLabel(frequencyBand);
    if (typeof occurrenceDays20d === "number") {
      return `近 20 日出現 ${occurrenceDays20d} 次${bandLabel ? `（${bandLabel}）` : ""}`;
    }
    return "歷史統計累積中";
  };
  return <>
    <Card className="tp-home-signals-card tp-home-target-signals-card"><div className="tp-home-target-section-title"><div><span className="tp-home-signal-emblem" aria-hidden="true"><Activity size={20} strokeWidth={2.2} /></span><div><h2 id="market-signals-title">今日市場訊號</h2><p>偵測市場異常變化，協助掌握今日值得關注的關鍵訊號。</p></div></div><button type="button" className="tp-home-target-outline-button" aria-haspopup="dialog" onClick={() => setShowCatalog(true)}><BarChart3 size={17} aria-hidden="true" />查看全部市場訊號<ChevronRight size={16} aria-hidden="true" /></button></div>{loading || resource.state === "UNAVAILABLE" || resource.state === "ERROR" ? <MainlinesState loading={loading} state={resource.state} reason={resource.reason} dataDate={resource.dataDate} section="今日市場訊號" /> : signals.length > 0 ? <><div className="tp-home-signal-grid">{visibleSignals.map((signal) => <article className={`tp-home-signal-card tp-home-signal-card--${signal.severity.toLowerCase()}`} key={signal.signalId ?? signal.key}><div className="tp-home-signal-card-heading"><strong>{signal.title ?? signal.name}</strong><b className="tp-home-signal-badge" data-temporal={signal.signalTemporalStatus ?? "OTHER"}>{temporalLabel(signal)}</b></div><small>{signal.occurrenceDays20d === null || signal.occurrenceDays20d === undefined ? "近20日發生狀態尚未完整" : `近20日發生 ${signal.occurrenceDays20d} 日`}</small><p>{signal.frequencyMessage ?? signal.summary ?? signal.interpretation}</p><ul>{(signal.evidence ?? []).map((item) => <li key={item}>{item}</li>)}</ul></article>)}</div>{signals.length > pageSize && <div className="tp-home-signal-pagination" aria-label="市場訊號翻頁控制"><button type="button" onClick={() => setSignalPage(Math.max(0, safePage - 1))} disabled={safePage === 0} aria-label="上一組市場訊號">上一組</button><span>顯示 {safePage * pageSize + 1}-{Math.min((safePage + 1) * pageSize, signals.length)} / {signals.length}</span><button type="button" onClick={() => setSignalPage(Math.min(pageCount - 1, safePage + 1))} disabled={safePage >= pageCount - 1} aria-label="下一組市場訊號">下一組</button></div>}</> : <div className="tp-home-target-signal-empty"><strong>{data?.headline ?? "今日市場訊號尚未完成。"}</strong>{data ? <ul>{(data.bullets ?? []).map((bullet) => <li key={bullet}>{bullet}</li>)}</ul> : <p>正式訊號依賴資料尚未完整發布。</p>}</div>}<CompactDisclosure loading={loading} resource={resource} sectionKey="dailyFocus" sectionLabel="今日市場訊號" /></Card>
    {showCatalog && <div className="tp-home-signal-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowCatalog(false); }}><section className="tp-home-signal-modal" role="dialog" aria-modal="true" aria-labelledby="market-signal-catalog-title"><div className="tp-home-signal-modal-heading"><div><span className="tp-overline">市場訊號總覽</span><h2 id="market-signal-catalog-title">完整市場訊號目錄</h2><p>資料日：{formatMarketDate(data?.dataDate)} · 首頁僅呈現今日觸發的重點訊號；以下列出全部 {catalogSignals.length} 項市場監測指標的當日判讀。</p></div><button type="button" aria-label="關閉市場訊號目錄" onClick={() => setShowCatalog(false)}>關閉</button></div>{catalogSignals.length > 0 && <div className="tp-home-signal-modal-filters" role="group" aria-label="篩選市場訊號狀態">{([["ALL", "全部"], ["ACTIVE", "今日觸發"], ["INACTIVE", "未觸發"], ["NOT_EVALUABLE", "資料待補"]] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={catalogFilter === key} onClick={() => setCatalogFilter(key)}>{label} <span>{catalogCounts[key]}</span></button>)}</div>}<div className="tp-home-signal-modal-list">{catalogSignals.length === 0 && <p role="status">正式訊號目錄尚未提供。</p>}{catalogSignals.length > 0 && filteredCatalog.length === 0 && <p role="status" className="tp-home-signal-modal-empty">此分類目前沒有符合的市場訊號。</p>}{filteredCatalog.map(({ catalog, current }) => {
      const statusCode = current?.signalStatus ?? "NOT_EVALUABLE";
      const isActive = statusCode === "ACTIVE" && current?.isActive === true;
      const reasonCode = signalReasonCode(current);
      const directionLabel = signalDirectionLabel(catalog.direction ?? current?.direction);
      const detailMessage = current?.frequencyMessage ?? current?.summary ?? catalog.description;
      return <article className={`tp-home-signal-modal-item ${isActive ? "is-active" : statusCode === "NOT_EVALUABLE" ? "is-pending" : "is-inactive"}`} key={catalog.signalId ?? catalog.key}>
        <div className="tp-home-signal-modal-item-title">
          <div className="tp-home-signal-modal-item-head">
            <span className="tp-home-signal-family">{signalFamilyLabel(catalog.signalFamily)}</span>
            <h3>{catalog.title ?? catalog.name}</h3>
            {directionLabel && <span className="tp-home-signal-direction">{directionLabel}</span>}
          </div>
          <span className="tp-home-signal-status-badge" data-status={statusCode}>{signalStatusLabel(statusCode)}</span>
        </div>
        <p className="tp-home-signal-modal-desc">{catalog.description}</p>
        <div className="tp-home-signal-modal-reading">
          <div><span>當日判讀</span><strong>{signalReasonLabel(reasonCode)}</strong></div>
          <div><span>觸發節奏</span><strong>{catalogTemporalLabel(current)}</strong></div>
          <div><span>近期頻率</span><strong>{catalogFrequencyLabel(current?.occurrenceDays20d, current?.frequencyBand)}</strong></div>
        </div>
        {detailMessage && detailMessage !== catalog.description && <p className="tp-home-signal-modal-summary">{detailMessage}</p>}
        {isActive && (current?.evidence ?? []).length > 0 && <div className="tp-home-signal-modal-evidence">{(current?.evidence ?? []).map((item) => <span key={item}>{item}</span>)}</div>}
      </article>;
    })}</div></section></div>}
  </>;
}

function homeLifecycleLabel(value: string | null | undefined): string | null {
  const labels: Readonly<Record<string, string>> = {
    MAIN_RISE: "主升", FERMENTING: "發酵", SPROUTING: "萌芽",
    BASE: "築底", MATURE: "高檔成熟", DECLINING: "衰退",
  };
  const normalized = value?.trim();
  if (!normalized) return null;
  if (Object.prototype.hasOwnProperty.call(labels, normalized)) return labels[normalized];
  return /[\u3400-\u9fff]/.test(normalized) ? normalized : null;
}

function homeGradeLabel(value: string | null | undefined): string {
  if (!value) return "等級尚未提供";
  if (/^[A-Z][+-]?$/.test(value)) return `${value} 級`;
  return /[\u3400-\u9fff]/.test(value) ? value : "等級尚未提供";
}

function homeTopicEventLabel(event: { eventType?: string; primaryEvent?: string; fromState?: Record<string, unknown> | null; toState?: Record<string, unknown> | null }): string {
  const from = typeof event.fromState?.lifecycle === "string" ? homeLifecycleLabel(event.fromState.lifecycle) : null;
  const to = typeof event.toState?.lifecycle === "string" ? homeLifecycleLabel(event.toState.lifecycle) : null;
  if (from && to && from !== to && (event.eventType === "LIFECYCLE_TRANSITION" || event.primaryEvent?.includes("→"))) return `${from} → ${to}`;
  const label = event.primaryEvent?.replace(/\b[A-Z][A-Z_]+\b/g, (code) => homeLifecycleLabel(code) ?? code).trim();
  if (label && /[\u3400-\u9fff]/.test(label)) return label;
  switch (event.eventType) {
    case "LIFECYCLE_TRANSITION": return "生命週期變化";
    case "GRADE_UPGRADE": return "評級上升";
    case "GRADE_DOWNGRADE": return "評級下降";
    default: return "題材狀態更新";
  }
}

function homeTopicMatches(event: { topic: string; topicSlug: string; lifecycle?: string | null; dailyGrade?: string | null; eventType?: string; primaryEvent?: string; fromState?: Record<string, unknown> | null; toState?: Record<string, unknown> | null }, query: string): boolean {
  const terms = query.normalize("NFKC").replace(/\s*→\s*/g, " ").trim().toLocaleLowerCase("zh-TW").split(/\s+/).filter(Boolean);
  const label = [event.topic, event.topicSlug, homeLifecycleLabel(event.lifecycle), homeGradeLabel(event.dailyGrade), homeTopicEventLabel(event)]
    .join(" ").normalize("NFKC").toLocaleLowerCase("zh-TW");
  return terms.every((term) => label.includes(term));
}

function homeMetric(value: number | null | undefined, signed = false): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${signed && value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

function MainlineMetric({ label, value, bar = false }: { label: string; value: number | null | undefined; bar?: boolean }) {
  const valid = typeof value === "number" && Number.isFinite(value);
  const tone = !valid || value === 0 ? "flat" : value > 0 ? "up" : "down";
  return <div className="tp-home-polish-metric"><span>{label}</span><b>{bar ? homeMetric(value) : valid ? formatMarketNumber(value) : "—"}</b>
    {bar && <i className="tp-home-polish-meter" aria-hidden="true">{valid && <i data-tone={tone} style={{ width: `${Math.min(100, Math.abs(value)).toFixed(1)}%` }} />}</i>}
  </div>;
}

function mainlineSummary(absolute: number | null | undefined, relative: number | null | undefined): string {
  const hasAbsolute = typeof absolute === "number" && Number.isFinite(absolute);
  const hasRelative = typeof relative === "number" && Number.isFinite(relative);
  if (!hasAbsolute && !hasRelative) return "正式強弱資料尚未提供。";
  if (!hasAbsolute) return "目前僅有相對大盤資料。";
  if (!hasRelative) return "目前僅有題材本身的強弱資料。";
  return "可查看題材頁，比較個別成分股的表現。";
}

function MainlineCards({ loading, resource, enrichment, calendarTrigger }: { loading: boolean; resource: ReturnType<typeof useTodayMainlines>["resource"]; enrichment?: Record<string, MainlineTopicEnrichment>; calendarTrigger?: React.ReactNode }) {
  return <section className="tp-home-section tp-home-mainline-section" aria-labelledby="mainline-title">
    <SectionHeading id="mainline-title" title="今日主線" description="依題材階段與強弱，整理今天值得優先研究的三個題材。" trailing={calendarTrigger} link={{ label: "查看全部題材", href: "/topics" }} />
    {loading || resource.state === "UNAVAILABLE" || resource.state === "ERROR"
      ? <MainlinesState loading={loading} state={resource.state} reason={resource.reason} dataDate={resource.dataDate} section="今日主線" />
      : <div className="tp-home-mainline-grid">{resource.data.map((topic, index) => {
        const lifecycle = homeLifecycleLabel(topic.lifecycle);
        const candidate = homeLifecycleLabel(topic.lifecycleCandidate);
        const streak = topic.lifecycleStreakDays;
        const persistence = typeof streak === "number" && streak > 0 ? `延續第 ${streak} 日`
          : /^延續第\s*\d+\s*日$/.test(topic.persistenceState ?? "") ? topic.persistenceState : null;
        const extra = enrichment?.[topic.slug];
        return <article className="tp-home-mainline-card tp-home-target-mainline-card" key={topic.slug}>
          <div className="tp-home-target-mainline-top"><span className="tp-home-target-rank">{index + 1}</span><h3>{topic.name}</h3>{topic.grade && <GradeChip grade={topic.grade} />}</div>
          <p className="tp-home-polish-mainline-stage">{[lifecycle ? `${lifecycle}階段` : "階段尚未提供", persistence, extra?.groupName].filter(Boolean).join(" · ")}</p>
          <div className="tp-home-polish-metrics"><MainlineMetric label="絕對強弱" value={topic.absoluteScore} bar /><MainlineMetric label="相對大盤" value={topic.relativeScore} bar /><MainlineMetric label="成分股數" value={topic.formalMemberCount ?? topic.stockCount} /></div>
          {candidate && candidate !== lifecycle && <small className="tp-home-polish-candidate">候選階段：{candidate}{topic.candidateConfirmation?.current !== undefined && topic.candidateConfirmation?.required !== undefined ? ` · ${topic.candidateConfirmation.current} / ${topic.candidateConfirmation.required}` : ""}</small>}
          {extra && extra.observedCount > 0 ? <div className="tp-home-mainline-evidence">
            <div className="tp-home-mainline-breadth"><span>成分股擴散</span><strong>{extra.positiveCount} / {extra.observedCount} 檔收紅</strong></div>
            {extra.leaders.length > 0 && <div className="tp-home-mainline-leaders">{extra.leaders.map((stock) => <Link href={`/stocks/${stock.code}`} key={stock.code}><span>{stock.name}</span><b data-tone={stock.changePct > 0 ? "up" : stock.changePct < 0 ? "down" : "flat"}>{stock.changePct > 0 ? "+" : ""}{stock.changePct.toFixed(1)}%</b></Link>)}</div>}
          </div> : <p className="tp-home-topic-detail">{mainlineSummary(topic.absoluteScore, topic.relativeScore)}</p>}
          <Link href={`/topics/${topic.slug}`} className="tp-home-card-action">進入題材頁 <ChevronRight size={16} aria-hidden="true" /></Link>
        </article>;
      })}</div>}
    <CompactDisclosure loading={loading} resource={resource} sectionKey="mainTopics" sectionLabel="今日主線" />
  </section>;
}


function TopicPulsePanel({ loading, resource }: { loading: boolean; resource: ReturnType<typeof useTodayMainlines>["resource"] }) {
  const [filter, setFilter] = useState<"TRANSITION" | "CANDIDATE" | "GRADE" | "ALL" | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const events = resource.marketEvents.data;
  const counts = {
    TRANSITION: events.filter((event) => event.eventType === "LIFECYCLE_TRANSITION").length,
    CANDIDATE: events.filter((event) => event.eventType === "LIFECYCLE_CANDIDATE").length,
    GRADE: events.filter((event) => event.eventType === "GRADE_CHANGE" || event.eventType === "GRADE_UPGRADE" || event.eventType === "GRADE_DOWNGRADE").length,
    ALL: events.length,
  };
  const activeFilter = filter ?? (counts.TRANSITION > 0 ? "TRANSITION" : "ALL");
  const filtered = events.filter((event) => {
    const matchesCategory = activeFilter === "ALL"
      ? true
      : activeFilter === "TRANSITION"
        ? event.eventType === "LIFECYCLE_TRANSITION"
        : activeFilter === "CANDIDATE"
          ? event.eventType === "LIFECYCLE_CANDIDATE"
          : event.eventType === "GRADE_CHANGE" || event.eventType === "GRADE_UPGRADE" || event.eventType === "GRADE_DOWNGRADE";
    return matchesCategory && homeTopicMatches(event, query);
  });
  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const setPulseFilter = (next: "TRANSITION" | "CANDIDATE" | "GRADE" | "ALL") => { setFilter(next); setPage(0); };
  return <section className="tp-home-section" aria-labelledby="topic-pulse-title">
    <Card className="tp-home-topic-pulse-card">
      <div className="tp-home-target-ticker-heading"><div><BarChart3 size={23} aria-hidden="true" /><div><h2 id="topic-pulse-title">題材動態快訊</h2><span>優先聚焦階段轉換與評級異動，快速掌握轉強起點。</span></div></div>
        <div className="tp-home-topic-pulse-filters" role="group" aria-label="題材動態篩選">
          <button type="button" aria-pressed={activeFilter === "TRANSITION"} onClick={() => setPulseFilter("TRANSITION")}>階段轉換 ({counts.TRANSITION})</button>
          <button type="button" aria-pressed={activeFilter === "CANDIDATE"} onClick={() => setPulseFilter("CANDIDATE")}>候選轉強 ({counts.CANDIDATE})</button>
          <button type="button" aria-pressed={activeFilter === "GRADE"} onClick={() => setPulseFilter("GRADE")}>評級異動 ({counts.GRADE})</button>
          <button type="button" aria-pressed={activeFilter === "ALL"} onClick={() => setPulseFilter("ALL")}>全部 ({counts.ALL})</button>
        </div>
      </div>
      {loading || resource.marketEvents.state === "UNAVAILABLE" || resource.marketEvents.state === "ERROR" || events.length === 0
        ? <MainlinesState loading={loading} state={resource.marketEvents.state} reason={resource.marketEvents.reason ?? "今日題材動態尚未提供。"} dataDate={resource.marketEvents.dataDate} section="題材動態" />
        : <>
          <label className="tp-home-polish-pulse-search"><span>搜尋題材動態</span><input type="search" placeholder="題材名稱、主升、衰退…" value={query} onChange={(event) => { setQuery(event.currentTarget.value); setPage(0); }} /></label>
          {visible.length === 0 ? <p className="tp-home-polish-pulse-empty" role="status">沒有符合條件的題材動態。</p> : <div className="tp-home-topic-pulse-grid">{visible.map((event) =>
            <Link className="tp-home-topic-pulse-item" href={`/topics/${event.topicSlug}`} key={event.topicSlug}>
              <span><strong>{event.topic}</strong><small>{event.status === "X_NOT_FOCUS" ? "X／暫不關注" : `${homeGradeLabel(event.dailyGrade)} · ${homeLifecycleLabel(event.lifecycle) ?? "階段尚未提供"}`}</small></span>
              <b>{homeTopicEventLabel(event)}</b><ChevronRight size={16} aria-hidden="true" />
            </Link>)}</div>}
          {filtered.length > 0 && <div className="tp-home-topic-pulse-pagination" aria-label="題材動態翻頁控制">
            <button type="button" onClick={() => setPage(safePage - 1)} disabled={safePage === 0}>上一組</button>
            <span>顯示 {safePage * pageSize + 1}-{Math.min((safePage + 1) * pageSize, filtered.length)} / {filtered.length} · 第 {safePage + 1} / {pageCount} 頁</span>
            <button type="button" onClick={() => setPage(safePage + 1)} disabled={safePage >= pageCount - 1}>下一組</button>
          </div>}
        </>}
      <CompactDisclosure loading={loading} resource={resource} sectionKey="marketEvents" sectionLabel="題材動態" />
    </Card>
  </section>;
}

function rotationListAvailable(resource: TodayRotationResource): boolean {
  return resource.state === "FORMAL" || resource.state === "PARTIAL" || resource.state === "STALE" || resource.state === "EMPTY";
}

function RotationBalanceBar({ loading, heating, cooling }: { loading: boolean; heating: TodayRotationResource; cooling: TodayRotationResource }) {
  if (loading) return null;
  const heatingCount = rotationListAvailable(heating) ? heating.data.length : null;
  const coolingCount = rotationListAvailable(cooling) ? cooling.data.length : null;
  const total = heatingCount !== null && coolingCount !== null ? heatingCount + coolingCount : null;
  const heatingRatio = total !== null && total > 0 && heatingCount !== null ? heatingCount / total * 100 : null;
  return <div className="tp-home-polish-rotation-balance" aria-label="升溫與退潮題材比例">
    <div className="tp-home-polish-rotation-balance-labels">
      <span data-tone="up">升溫 <b>{heatingCount ?? "—"}</b>{heatingRatio !== null && <small> · {heatingRatio.toFixed(1)}%</small>}</span>
      {total !== null && <small>合計 {total}</small>}
      <span data-tone="down">退潮 <b>{coolingCount ?? "—"}</b>{heatingRatio !== null && <small> · {(100 - heatingRatio).toFixed(1)}%</small>}</span>
    </div>
    {heatingRatio !== null ? <div className="tp-home-polish-rotation-bar" aria-hidden="true"><i style={{ width: `${heatingRatio}%` }} /><i style={{ width: `${100 - heatingRatio}%` }} /></div>
      : <small>{total === 0 ? "目前沒有符合條件的題材。" : "部分題材資料尚未提供，暫不計算比例。"}</small>}
  </div>;
}

function rotationPage<T>(items: T[], requested: number) {
  const pageSize = 6;
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(Math.max(requested, 0), pageCount - 1);
  const offset = page * pageSize;
  return { page, pageCount, offset, rows: items.slice(offset, offset + pageSize) };
}

function rotationDetails(topic: TodayRotationResource["data"][number]): string {
  return [
    `今日絕對強度：${homeMetric(topic.absoluteScore ?? topic.currentAbsoluteScore)}`,
    `近 5 日中位數：${homeMetric(topic.baselineMedian ?? topic.baselineMedian5d)}`,
    `變化：${homeMetric(topic.strengthDelta, true)}`,
  ].join("｜");
}

function RotationCard({ loading, resource, direction }: { loading: boolean; resource: TodayRotationResource; direction: "heating" | "cooling" }) {
  const [requestedPage, setPage] = useState(0);
  const isHeating = direction === "heating";
  const section = isHeating ? "快速升溫" : "快速退潮";
  const available = rotationListAvailable(resource);
  const { page, pageCount, rows, offset } = rotationPage(resource.data, requestedPage);
  return <Card className={`tp-home-rotation-card tp-home-target-rotation-card tp-home-rotation-card--${isHeating ? "warming" : "cooling"}`}>
    <div className="tp-home-target-rotation-title">
      {isHeating ? <TrendingUp size={22} aria-hidden="true" /> : <TrendingDown size={22} aria-hidden="true" />}<h3>{section}</h3>{available && <span>共 {resource.data.length} 個題材</span>}
    </div>
    {loading || !available ? <MainlinesState loading={loading} state={resource.state} reason={resource.reason} dataDate={resource.dataDate} section={section} />
      : resource.data.length === 0 ? <MainlinesState loading={false} state="EMPTY" reason={`${section}目前沒有符合結果。`} dataDate={resource.dataDate} section={section} />
      : <>
        <div className="tp-home-topic-list tp-home-polish-rotation-rows">{rows.map((topic, index) => {
          const tone = topic.strengthDelta > 0 ? "up" : topic.strengthDelta < 0 ? "down" : "flat";
          const count = typeof topic.observedStockCount === "number" && Number.isFinite(topic.observedStockCount) ? `${formatMarketNumber(topic.observedStockCount)} 檔` : null;
          return <Link href={`/topics/${topic.topicSlug}`} key={topic.topicSlug}>
            <span className="tp-home-target-rotation-rank">{String(offset + index + 1).padStart(2, "0")}</span>
            <span className="tp-home-polish-rotation-topic"><b>{topic.topic}</b><small>{[homeGradeLabel(topic.currentGrade), homeLifecycleLabel(topic.lifecycle) ?? "階段尚未提供", count].filter(Boolean).join(" · ")}</small></span>
            <span className="tp-home-polish-rotation-delta" title={rotationDetails(topic)}><small>較 5 日</small><b data-tone={tone}>{homeMetric(topic.strengthDelta, true)}</b></span>
          </Link>;
        })}</div>
        <nav className="tp-home-polish-rotation-pager" aria-label={`${section}翻頁`}>
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>上一頁</button><span aria-live="polite">{page + 1} / {pageCount}</span><button type="button" disabled={page >= pageCount - 1} onClick={() => setPage(page + 1)}>下一頁</button>
        </nav>
      </>}
    <CompactDisclosure loading={loading} resource={resource} sectionKey={isHeating ? "heatingTopics" : "coolingTopics"} sectionLabel={section} />
  </Card>;
}


// Today 只提供正式機會資料的摘要入口；完整內容維持在機會頁。
function OpportunityTeaserCard({ loading, resource }: { loading: boolean; resource: TodayOpportunityResource }) {
  const formal = resource.state === "FORMAL";
  // The complete opportunity surface is linked by href="/opportunities" from the heading above.
  return <Card className="tp-home-opportunities-card"><SectionHeading id="opportunities-title" title="今日機會" description="只顯示具備明確發布狀態的機會資料。" link={{ label: "查看全部機會", href: "/opportunities" }} />{loading || !formal ? <MainlinesState loading={loading} state={resource.state} reason={resource.reason ?? "今日機會資料尚未提供。"} dataDate={resource.dataDate} section="今日機會" /> : <div className="tp-home-opportunity-summary"><strong>正式機會資料已發布</strong><span>{resource.data.length} 個題材入口可供進一步研究。</span></div>}<CompactDisclosure loading={loading} resource={resource} sectionKey="opportunities" sectionLabel="今日機會" /></Card>;
}

export default function TodayMarketPage() {
  const mainlines = useTodayMainlines();
  const [showCalendar, setShowCalendar] = useState(false);
  const mainlineSlugs = mainlines.resource.data.map((topic) => topic.slug);
  const mainlineEnrichment = useMainlineEnrichment(mainlineSlugs);
  const calendarTrigger = <button
    type="button"
    className="tp-home-target-outline-button tp-home-calendar-trigger"
    aria-haspopup="dialog"
    onMouseEnter={prefetchTopicCalendar}
    onFocus={prefetchTopicCalendar}
    onClick={() => setShowCalendar(true)}
  ><CalendarRange size={16} aria-hidden="true" />近 30 日題材日曆</button>;
  return <PageContainer className="tp-home-page-container" title="今日市場" hideHeader><div className="tp-home-content">{mainlines.loading && <TodayMarketLoadingStage />}<section className="tp-home-section" aria-labelledby="market-overview-title"><MarketOverviewCard loading={mainlines.loading} resource={mainlines.resource.marketOverview} refresh={mainlines.refresh} /></section><section className="tp-home-section" aria-labelledby="market-signals-title"><MarketSignalCards loading={mainlines.loading} resource={mainlines.resource.dailyFocus} /></section><MainlineCards loading={mainlines.loading} resource={mainlines.resource} enrichment={mainlineEnrichment} calendarTrigger={calendarTrigger} /><TopicPulsePanel loading={mainlines.loading} resource={mainlines.resource} /><section className="tp-home-section" aria-labelledby="rotation-title"><SectionHeading id="rotation-title" title="快速升溫／快速退潮" description="比較正式絕對強度與前 5 個可比交易日中位數；歷史不足時明確顯示不可評估。" /><RotationBalanceBar loading={mainlines.loading} heating={mainlines.resource.heating} cooling={mainlines.resource.cooling} /><div className="tp-home-rotation-grid"><RotationCard loading={mainlines.loading} resource={mainlines.resource.heating} direction="heating" /><RotationCard loading={mainlines.loading} resource={mainlines.resource.cooling} direction="cooling" /></div></section><section className="tp-home-section" aria-labelledby="opportunities-title"><OpportunityTeaserCard loading={mainlines.loading} resource={mainlines.resource.opportunities} /></section></div><TopicCalendarModal open={showCalendar} onClose={() => setShowCalendar(false)} /></PageContainer>;
}
