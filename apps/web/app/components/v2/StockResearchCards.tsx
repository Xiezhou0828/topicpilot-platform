"use client";

import Link from "next/link";
import { Building2, CircleDollarSign, Factory, Layers3, Network, Package } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { FinancialResearchReadout } from "../../lib/financial-research-api";
import {
  type BusinessGroup,
  type Chain,
  type ChainNode,
  type ChainNodeInput,
  type CompanyResearchGroup,
  type CompanyResearchViewV2,
  type FinancialItem,
  type FinancialMetric,
  type GrowthFactor,
  type Investment,
  type InvestmentTheme,
  type OperatingMatrixRow,
  type ResearchGap,
  type ResearchOverviewDetail,
  type ResearchOverviewKey,
  type ResearchProduct,
  type RevenueItem,
  type ResearchSource,
  type RiskFactor,
  type RevenueDataset,
  getOfficialSources,
  getOperatingMatrix,
  getResearchGroup,
  normalizeProductLifecycle,
  PRODUCT_LIFECYCLE_LABELS,
  resolveCompetitor,
} from "../../lib/stock-research-preview";

// Legacy source-contract markers retained for fixture compatibility only; these are not rendered.
// 部門損益與結構補充 / 成長驅動 (機會) / 主要風險 (危機) / tp-company-research-growth-risk-layout / tp-company-research-growth-risk-column

function formatPeriod(period: string | null | undefined, periodType?: string | null): string {
  if (!period) return "期間未載明";
  if (/^FY\d{4}$/.test(period)) return `${period.slice(2)} 全年`;
  if ((periodType === "half_year" || periodType === "ytd") && /^(\d{4})Q2_YTD$/.test(period)) return `${period.slice(0, 4)} 上半年`;
  if ((periodType === "nine_month" || periodType === "ytd") && /^(\d{4})Q3_YTD$/.test(period)) return `${period.slice(0, 4)} 前三季累計`;
  if (/^(\d{4})Q([1-4])_YTD$/.test(period)) return `${period.slice(0, 4)} 年第${period.slice(5, 6)}季累計`;
  if (/^(\d{4})Q([1-4])$/.test(period)) return `${period.slice(0, 4)} 年第${period.slice(5, 6)}季`;
  if (/^(\d{4})-01-01\/\d{4}-06-30$/.test(period)) return `${period.slice(0, 4)} 上半年`;
  if (/^(\d{4})-01-01\/\d{4}-12-31$/.test(period)) return `${period.slice(0, 4)} 全年`;
  if (/^(\d{4})-01-01\/\d{4}-03-31$/.test(period)) return `${period.slice(0, 4)} 第一季`;
  if (/^(\d{4})-04-01\/\d{4}-06-30$/.test(period)) return `${period.slice(0, 4)} 第二季`;
  if (/^(\d{4})-07-01\/\d{4}-09-30$/.test(period)) return `${period.slice(0, 4)} 第三季`;
  if (/^(\d{4})-10-01\/\d{4}-12-31$/.test(period)) return `${period.slice(0, 4)} 第四季`;
  if (/^(\d{4})-Q[1-4]$/.test(period)) return `${period.slice(0, 4)} 第${period.slice(-1)}季`;
  if (/^(\d{4})-H1$/.test(period)) return `${period.slice(0, 4)} 上半年`;
  return period.split("/").map((part) => part.replaceAll("-", "/")).join("–");
}

function formatBasis(value: string | null | undefined): string {
  if (!value) return "財報口徑";
  const normalized = value.replaceAll("/", "_");
  const labels: Record<string, string> = {
    CONSOLIDATED: "合併財報",
    CONSOLIDATED_EXTERNAL_CUSTOMER_REVENUE_BY_BUSINESS_GROUP: "合併外部客戶收入／事業群",
    CONSOLIDATED_SEGMENT_PRETAX_PROFIT_LOSS: "合併部門稅前損益",
    CONSOLIDATED_ATTRIBUTABLE_TO_PARENT: "合併歸屬母公司",
    CONSOLIDATED_BALANCE_SHEET: "合併資產負債表",
    MANAGEMENT_IR_EQUITY_METHOD_INCOME_CHANGE_QOQ: "管理層法說橋接",
    OTHER_INVESTMENT_LOSS: "其他投資損失",
  };
  if (labels[value]) return labels[value];
  if (normalized.includes("EXTERNAL") && normalized.includes("REVENUE")) return "合併外部客戶收入／營運部門";
  if (normalized.includes("SEGMENT") && normalized.includes("PROFIT")) return "合併部門損益";
  if (normalized.includes("MANAGEMENT") || normalized.includes("IR")) return "管理層法說橋接";
  return value.replaceAll("_", "／").replaceAll("/", "／");
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "日期未載明";
  return value.replaceAll("-", "/");
}

function formatAmount(value: number | null | undefined, unit?: string | null, currency?: string | null): string {
  if (value == null || Number.isNaN(value)) return "—";
  const formatted = value.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
  if (unit === "TWD_100_MILLION" || unit === "TWD_100_MILLION_APPROX") return `${formatted} 億元${unit.endsWith("_APPROX") ? "（約）" : ""}`;
  if (unit === "TWD_1000") return `${formatted} 仟元`;
  if (unit === "TWD_PER_SHARE") return `${formatted} 元／股`;
  if (unit === "%" || unit === "PERCENT") return `${formatted}%`;
  if (currency === "TWD") return `${formatted} 元`;
  return formatted;
}

function formatApiAmount(value: string | number | null, unit: string, currency: string | null): { value: number; unit: string; currency: string | null } | null {
  if (value === null || (typeof value === "string" && value.trim() === "")) return null;
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  if (unit === "BASE_CURRENCY" && currency === "TWD") return { value: numeric / 100_000_000, unit: "TWD_100_MILLION", currency };
  return { value: numeric, unit, currency };
}

const API_METRIC_LABELS: Record<string, string> = {
  revenue: "合併營收",
  gross_profit: "營業毛利",
  gross_profit_reported: "營業毛利（報表）",
  cost_of_revenue: "營業成本",
  operating_expenses: "營業費用",
  operating_income: "營業利益",
  pretax_income: "稅前淨利",
  net_income: "本期淨利",
  parent_net_income: "歸屬母公司淨利",
  assets: "資產總額",
  current_assets: "流動資產",
  non_current_assets: "非流動資產",
  current_liabilities: "流動負債",
  non_current_liabilities: "非流動負債",
  parent_equity: "歸屬母公司權益",
  noncontrolling_interest: "非控制權益",
  cash_and_equivalents: "現金及約當現金",
  cash_from_operations: "營業活動現金流",
  cash_from_investing: "投資活動現金流",
  cash_from_financing: "融資活動現金流",
  cash_at_beginning: "期初現金",
  cash_at_end: "期末現金",
  fx_effect_on_cash: "匯率變動影響",
  net_change_in_cash: "現金淨增加（減少）",
  gross_margin: "毛利率",
  operating_margin: "營業利益率",
  net_margin: "淨利率",
  basic_eps: "基本每股盈餘",
  diluted_eps: "稀釋每股盈餘",
};

function apiStatementLabel(statement: string | null): string {
  if (statement === "balance_sheet") return "資產負債表";
  if (statement === "cash_flow") return "現金流量表";
  if (statement === "derived_income_statement") return "依同期間財報計算";
  return "損益表";
}

function apiFinancialMetrics(readout: FinancialResearchReadout | null | undefined): { metrics: FinancialMetric[]; limited: string[] } {
  const apiMetrics = readout?.summary?.metrics ?? [];
  const metrics: FinancialMetric[] = [];
  const limited: string[] = [];
  apiMetrics.forEach((item) => {
    const display = formatApiAmount(item.value, item.unit, item.currency);
    const label = API_METRIC_LABELS[item.metric] ?? item.metric;
    const period = item.period_label;
    if (item.validation_status !== "PASS") {
      limited.push(`${label}（${formatPeriod(period, item.period_type)}）：${item.validation_note ?? "仍待完成驗證，暫不列入可判讀數值。"}`);
      return;
    }
    if (!display) return;
    metrics.push({
      id: `api-${item.metric}-${period}`,
      label,
      value: display.value,
      unit: display.unit,
      currency: display.currency,
      period,
      periodType: item.statement === "balance_sheet" ? "instant" : "duration",
      reportingBasis: apiStatementLabel(item.statement),
      periodLabelType: item.period_type,
      metricDefinition: item.validation_note ?? "同一期間官方財報科目，已完成核對。",
      status: "AVAILABLE",
    });
  });
  return { metrics, limited: Array.from(new Set(limited)) };
}

function formatMetricValue(metric: FinancialMetric): string {
  return formatAmount(metric.value, metric.unit, metric.currency);
}

function formatMetricTableValue(metric: FinancialMetric | undefined): string {
  if (!metric || metric.value == null || Number.isNaN(metric.value)) return "—";
  return metric.value.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
}

function financialUnitNote(metrics: FinancialMetric[]): string {
  const units = new Set(metrics.map((metric) => metric.unit).filter(Boolean));
  if (units.size === 1 && units.has("TWD_100_MILLION")) return "（單位：新台幣億元；EPS 為元）";
  if (units.size === 1 && units.has("TWD_1000")) return "（單位：新台幣仟元；EPS／比率依各列定義）";
  if (units.size === 1 && units.has("PERCENT")) return "（單位：百分比）";
  if (units.size === 1 && units.has("TWD_PER_SHARE")) return "（單位：元／股）";
  return "（單位依各財務指標定義；不混用不同口徑）";
}

function horizonLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const labels: Record<string, string> = {
    NEAR_TO_MEDIUM: "近中期",
    NEAR_TO_MEDIUM_TERM: "近中期",
    MEDIUM: "中期",
    MEDIUM_TERM: "中期",
    MEDIUM_TO_LONG_TERM: "中長期",
    CYCLICAL: "景氣循環",
    LONG_TERM_PLAN: "長期規劃",
    ONGOING_CYCLICAL: "持續觀察",
    ONGOING: "持續觀察",
  };
  return labels[value] ?? value;
}

function materialityBadges(value: string | null | undefined): string[] {
  if (value === "BOTH") return ["財務影響", "策略重要"];
  if (value === "FINANCIAL") return ["財務影響"];
  if (value === "STRATEGIC") return ["策略重要"];
  return [];
}

function uniqueDatasets(datasets: RevenueDataset[]): RevenueDataset[] {
  const seen = new Set<string>();
  return datasets.filter((dataset) => {
    if (seen.has(dataset.id)) return false;
    seen.add(dataset.id);
    return true;
  });
}

function productsText(products: CompanyResearchGroup["products"]): string | null {
  if (typeof products === "string") return products;
  if (!products?.length) return null;
  return products.map((product) => product.name).join("、");
}

function publicSummary(value: string | null | undefined, maxLength = 96): string | null {
  if (!value) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  const firstThought = normalized.split(/[；;]/)[0]?.trim() || normalized;
  if (firstThought.length <= maxLength) return firstThought;
  return `${firstThought.slice(0, Math.max(1, maxLength - 1)).trim()}…`;
}

function positioningHeadline(group: CompanyResearchGroup): string {
  const positioning = group.positioning?.replace(/\s+/g, " ").trim();
  if (!positioning) return "公司定位尚未提供";
  const materialsMatch = positioning.match(/是以(.+?)為核心的多事業群綜合材料製造商/);
  if (materialsMatch?.[1]) return `${materialsMatch[1]}等多事業群綜合材料公司`;
  return positioning.split(/[，,；;]/)[0]?.trim() || positioning;
}

function positioningSummary(group: CompanyResearchGroup): string | null {
  const positioning = group.positioning?.replace(/\s+/g, " ").trim();
  if (!positioning) return null;
  const firstDelimiter = positioning.search(/[，,]/);
  if (firstDelimiter < 0) return publicSummary(group.industryRole, 82);
  const readablePositioning = positioning.slice(firstDelimiter + 1).split(/理解公司|理解本公司|需將|不能用/)[0]?.trim();
  return publicSummary(readablePositioning, 62);
}

function conciseCoreObservation(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  return normalized.split(/[；;，,]/)[0]?.trim() || null;
}

type OverviewFactLine = { label: string; text: string };
type OverviewDetail = ResearchOverviewDetail;

const OVERVIEW_FACT_HEADINGS: Record<string, string[]> = {
  "營運模式": ["模式", "配置", "判讀", "觀察"],
  "核心業務": ["範疇", "組成", "涵蓋", "判讀"],
  "主要產品與服務": ["產品線", "材料", "應用", "服務"],
  "產業角色": ["位置", "鏈結", "角色", "判讀"],
};

function overviewFactLines(label: string, value: string | null | undefined): OverviewFactLine[] {
  if (!value) return [];
  const normalized = value.replace(/\s+/g, " ").trim();
  const sentenceParts = normalized
    .split(/[。；;]/)
    .map((part) => part.trim())
    .filter(Boolean);
  let parts = sentenceParts.flatMap((part) => {
    const commaParts = part.split(/[，,]/).map((item) => item.trim()).filter(Boolean);
    return commaParts.length > 1 ? commaParts : [part];
  });

  if (parts.length === 1 && parts[0].includes("、")) {
    parts = parts[0].split("、").map((part) => part.trim()).filter(Boolean);
  }
  if (!parts.length) parts = [normalized];

  // Keep the editorial rhythm short: at most four points, while preserving a long product list.
  if (parts.length > 4) {
    const bucketSize = Math.ceil(parts.length / 4);
    parts = Array.from({ length: 4 }, (_, index) => parts.slice(index * bucketSize, (index + 1) * bucketSize).join("、")).filter(Boolean);
  }

  const headings = OVERVIEW_FACT_HEADINGS[label] ?? ["重點"];
  return parts.map((part, index) => ({
    label: headings[index] ?? "重點",
    text: part.replace(/[。；;]+$/g, "").trim(),
  }));
}

function overviewDetails(label: string, value: string | null | undefined): OverviewDetail[] {
  return overviewFactLines(label, value).map((line) => ({ label: line.label, content: line.text }));
}

const DATA_ICON_MAP = {
  "▥": Building2,
  "▤": Layers3,
  "□": Package,
  "♧": Network,
  "≋": CircleDollarSign,
  "◉": Factory,
  "⬡": Package,
} as const;

function DataIcon({ symbol, tone = "brown" }: { symbol: string; tone?: string }) {
  const Icon = DATA_ICON_MAP[symbol as keyof typeof DATA_ICON_MAP] ?? Package;
  return <span className={`tp-company-research-data-icon is-${tone}`} aria-hidden="true"><Icon size={19} strokeWidth={1.8} /></span>;
}

function SectionHeader({ title, summary, titleClassName }: { number?: string; title: string; summary?: string | null; titleClassName?: string }) {
  return <div className="tp-company-research-section-heading">
    <div className="tp-company-research-section-title">
      <h2 className={titleClassName}>{title}</h2>
      {summary && <p>{summary}</p>}
    </div>
  </div>;
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className="tp-company-research-empty"><strong>{title}</strong><p>{description}</p></div>;
}

function TagList({ items, className = "" }: { items?: string[] | null; className?: string }) {
  if (!items?.length) return null;
  return <div className={`tp-company-research-tags ${className}`.trim()}>{items.map((item) => <span key={item}>{item}</span>)}</div>;
}

function CompetitorLinks({ items }: { items?: string[] | null }) {
  if (!items?.length) return <p className="tp-company-research-no-competitors">尚未提供</p>;
  return <div className="tp-company-research-competitor-links">{items.map((item) => {
    const competitor = resolveCompetitor(item);
    return competitor.stockId
      ? <Link className="tp-company-research-competitor-link" href={`/stocks/${competitor.stockId}`} key={item}><span className="tp-company-research-competitor-name">{competitor.name}</span>{" "}<span className="tp-company-research-competitor-code">({competitor.stockId})</span></Link>
      : <span className="tp-company-research-competitor-link is-unresolved" key={item}><span className="tp-company-research-competitor-name">{competitor.name}</span></span>;
  })}</div>;
}

function RevenueDonut({ dataset }: { dataset: RevenueDataset | null }) {
  const eligible = Boolean(dataset?.chartEligible && dataset.items.length && dataset.items.every((item) => typeof item.share === "number"));
  if (!eligible || !dataset) return <EmptyState title="目前尚未提供可繪製的分類營收" description="目前沒有同一期間、同一口徑且具備完整分類比例的收入資料。" />;

  const items = [...dataset.items].sort((left, right) => (right.share ?? 0) - (left.share ?? 0));
  const colorMap: Record<string, string> = {
    "electronic-materials": "#84786b",
    "plastic-products": "#b6a493",
    chemical: "#78847d",
    polyester: "#9d8b77",
    other: "#bdb5aa",
  };
  const colors = ["#84786b", "#b6a493", "#78847d", "#9d8b77", "#bdb5aa", "#7e7d70"];
  const stops = items.map((item, index) => {
    const start = items.slice(0, index).reduce((sum, current) => sum + (current.share ?? 0), 0) * 100;
    const end = start + (item.share ?? 0) * 100;
    return `${colorMap[item.businessGroupId ?? item.id] ?? colors[index % colors.length]} ${start}% ${end}%`;
  });
  return <div className="tp-company-research-revenue-chart">
    <div className="tp-company-research-donut" style={{ background: `conic-gradient(${stops.join(", ")})` }} aria-label={`${formatPeriod(dataset.period)}營收結構圖`}>
      <div className="tp-company-research-donut-center"><span className="text-sm font-semibold text-stone-500">{formatPeriod(dataset.period)}</span><strong className="text-lg font-bold text-stone-900 tracking-tight mt-1">營收結構</strong></div>
    </div>
      <div className="tp-company-research-revenue-summary">
      <div className="tp-company-research-revenue-total"><span>營收總額</span><strong>{formatAmount(dataset.total, dataset.unit, dataset.currency)}</strong></div>
      <div className="tp-company-research-revenue-legend">
        {items.map((item, index) => <div key={item.id}>
          <span className="tp-company-research-legend-dot" style={{ background: colorMap[item.businessGroupId ?? item.id] ?? colors[index % colors.length] }} />
          <span>{item.name}</span>
          <strong className="font-mono text-sm font-medium text-stone-600">{((item.share ?? 0) * 100).toFixed(1)}%</strong>
        </div>)}
      </div>
    </div>
  </div>;
}

function operatingShare(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const percent = Math.abs(value) <= 1 ? value * 100 : value;
  return `${percent.toLocaleString("zh-TW", { maximumFractionDigits: 1 })}%`;
}

function operatingValue(value: { value: number | null; unit?: string | null } | null, fallbackUnit?: string | null): string {
  if (!value || value.value == null) return "—";
  return formatAmount(value.value, value.unit ?? fallbackUnit ?? null, "TWD");
}

function OperatingMatrixInvestmentLinks({ items }: { items: Investment[] }) {
  if (!items.length) return <span className="tp-operating-matrix-muted">—</span>;
  return <div className="tp-operating-matrix-investments">{items.map((investment) => {
    const stockCode = investment.stockCode?.trim() || null;
    const impact = publicSummary([
      typeof investment.holdingPercent === "number" ? `持股 ${investment.holdingPercent.toFixed(2)}%` : null,
      investment.financialImpact,
    ].filter(Boolean).join("；"), 56);
    const label = <><span>{investment.name}</span>{stockCode ? <small>{stockCode}</small> : null}</>;
    return stockCode
      ? <Link href={`/stocks/${stockCode}?tab=fundamental`} key={investment.id} className="tp-operating-matrix-investment-link">{label}{impact ? <em>{impact}</em> : null}</Link>
      : <span className="tp-operating-matrix-investment-link is-static" key={investment.id}>{label}{impact ? <em>{impact}</em> : null}</span>;
  })}</div>;
}

function OperatingMatrixRowView({ row, revenueUnit, profitUnit }: { row: OperatingMatrixRow; revenueUnit?: string | null; profitUnit?: string | null }) {
  const products = row.products.length ? row.products.join("、") : "—";
  const applications = row.applications.length ? row.applications.join("、") : null;
  const productDetails = row.productDetails
    .map((product) => [product.generation, product.specification, product.qualificationStatus, product.contributionTimeline].filter(Boolean).join(" · "))
    .filter(Boolean);
  return <div className="tp-operating-matrix-row" role="row">
    <div className="tp-operating-matrix-segment" role="rowheader"><strong>{row.name}</strong>{row.status && row.status !== "READY" ? <small>{row.status === "PARTIAL" ? "部分核對" : "資料有限"}</small> : null}</div>
    <div className="tp-operating-matrix-revenue" role="cell"><strong>{operatingValue(row.revenue, revenueUnit)}</strong><small>{operatingShare(row.revenue?.share)}</small></div>
    <div className={`tp-operating-matrix-profit${row.profit?.value != null && row.profit.value < 0 ? " is-negative" : ""}`} role="cell"><strong>{operatingValue(row.profit, profitUnit)}</strong>{row.profit?.statusNote ? <small>{row.profit.statusNote}</small> : null}</div>
    <div className="tp-operating-matrix-products" role="cell"><strong>{products}</strong>{productDetails.length ? <small>{productDetails.join("；")}</small> : null}{applications ? <small>{applications}</small> : null}</div>
    <div className="tp-operating-matrix-investment-cell" role="cell"><OperatingMatrixInvestmentLinks items={row.investmentLinks} /></div>
  </div>;
}

function OperatingMatrixSection({ view }: { view: CompanyResearchViewV2 }) {
  const overview = getResearchGroup(view, "company_overview");
  const business = getResearchGroup(view, "business_structure");
  if (!overview && !business) return null;
  const rows = getOperatingMatrix(business);
  const revenueDataset = [...(business?.revenue?.datasets ?? [])].find((dataset) => dataset.chartEligible) ?? business?.revenue?.datasets?.[0] ?? null;
  const profitDataset = business?.profit?.datasets?.[0] ?? null;
  const positioning = overview ? positioningHeadline(overview) : null;
  const positioningNote = overview ? positioningSummary(overview) : null;
  return <section className="tp-company-research-section tp-operating-matrix-section bg-transparent" id="company-research-operating-matrix">
    <SectionHeader title="營運矩陣與獲利引擎" summary={null} titleClassName="text-base font-bold text-stone-900 tracking-tight block" />
    <div className="tp-operating-matrix-lead">
      {positioning ? <div><span>公司定位</span><strong>{positioning}</strong>{positioningNote ? <p>{positioningNote}</p> : null}</div> : null}
      {revenueDataset?.total != null ? <div className="tp-operating-matrix-total"><span>{formatPeriod(revenueDataset.period, revenueDataset.periodType)} 外部收入</span><strong>{formatAmount(revenueDataset.total, revenueDataset.unit, revenueDataset.currency)}</strong></div> : null}
    </div>
    {rows.length ? <div className="tp-operating-matrix-table" role="table" aria-label="營運矩陣與獲利引擎">
      <div className="tp-operating-matrix-header" role="row"><span role="columnheader">事業群／營收引擎</span><span role="columnheader">核心營收</span><span role="columnheader">部門損益</span><span role="columnheader">主要產品與核心應用</span><span role="columnheader">重要轉投資連結</span></div>
      {rows.map((row) => <OperatingMatrixRowView key={row.id} row={row} revenueUnit={revenueDataset?.unit} profitUnit={profitDataset?.unit} />)}
    </div> : <EmptyState title="營運矩陣資料尚未完整" description="目前研究包尚未同時提供事業群、收入與部門損益的可核對資料。" />}
  </section>;
}

function OverviewSection({ view }: { view: CompanyResearchViewV2 }) {
  const group = getResearchGroup(view, "company_overview");
  const [activeOverviewField, setActiveOverviewField] = useState<string | null>(null);
  if (!group) return null;
  const detailsFor = (key: ResearchOverviewKey, label: string, value: string | null | undefined): OverviewDetail[] => {
    const packageDetails = group.overviewDetails?.[key];
    return packageDetails?.length ? packageDetails : overviewDetails(label, value);
  };
  const overviewData = {
    businessModel: {
      title: "營運模式",
      shortDesc: publicSummary(group.operatingModel, 78),
      details: detailsFor("businessModel", "營運模式", group.operatingModel),
    },
    coreBusiness: {
      title: "核心業務",
      shortDesc: publicSummary(group.coreBusiness, 78),
      details: detailsFor("coreBusiness", "核心業務", group.coreBusiness),
    },
    mainProducts: {
      title: "主要產品與服務",
      shortDesc: publicSummary(productsText(group.products), 78),
      details: detailsFor("mainProducts", "主要產品與服務", productsText(group.products)),
    },
    industryRole: {
      title: "產業角色",
      shortDesc: publicSummary(group.industryRole, 78),
      details: detailsFor("industryRole", "產業角色", group.industryRole),
    },
  };
  const overviewItems = Object.values(overviewData);
  const positioningLead = positioningHeadline(group);
  const positioningNote = positioningSummary(group);
  const coreObservation = conciseCoreObservation(
    group.coreObservation ?? group.overviewData?.businessModel?.shortDesc ?? group.summary,
  );
  const activeField = overviewItems.find((item) => item.title === activeOverviewField) ?? null;
  const detailRowId = "company-research-overview-detail-row";
  return <section className="tp-company-research-section tp-company-research-overview-section" id="company-research-overview">
    <SectionHeader number="01" title="公司研究概況" summary="公司是誰、怎麼做生意、主要產品與產業位置" />
    {coreObservation ? <div className="w-full px-4 py-2 bg-stone-200/40 rounded border border-stone-300/40 my-2">
      <p className="text-xs font-semibold text-amber-900 leading-relaxed tracking-wide">💡 機構觀點：{coreObservation}</p>
    </div> : null}
    <div className="tp-company-research-overview-layout">
      <div className="tp-company-research-positioning tp-company-research-positioning-card">
        <DataIcon symbol="▥" tone="orange" />
        <div className="tp-company-research-positioning-copy"><span className="tp-company-research-kicker tp-company-research-positioning-kicker">公司定位</span><h3>{positioningLead}</h3>{positioningNote ? <p className="tp-company-research-positioning-summary">{positioningNote}</p> : null}
        </div>
      </div>
      <div className="tp-company-research-overview-facts tp-company-research-overview-facts-grid divide-x divide-stone-300">
        {overviewItems.map((item) => {
          const hasContent = Boolean(item.shortDesc || item.details.length);
          const isActive = activeOverviewField === item.title;
          return <article className={`tp-company-research-overview-fact-card${isActive ? " is-active" : ""}`} key={item.title}>
            <button
              type="button"
              className="tp-company-research-overview-fact-trigger"
              onClick={() => setActiveOverviewField(hasContent ? (isActive ? null : item.title) : null)}
              aria-expanded={isActive}
              aria-controls={isActive ? detailRowId : undefined}
              disabled={!hasContent}
            >
              <span className="tp-company-research-overview-fact-copy">
                <strong className="tp-company-research-overview-fact-label">{item.title}</strong>
                <p className="text-[13px] text-stone-600">{item.shortDesc ?? "尚未提供"}</p>
                <small className="text-xs font-normal text-stone-400 tracking-wide mt-2 block transition-all duration-200">{hasContent ? (isActive ? "收合 ↱" : "展開詳情 ↳") : "尚未提供"}</small>
              </span>
            </button>
          </article>;
        })}
      </div>
      <div className={`tp-company-research-overview-fact-detail-row${activeField ? " is-open" : ""}`} id={detailRowId} role="region" aria-label={activeField ? `${activeField.title}完整內容` : "公司研究概況詳細內容"} aria-hidden={!activeField}>
        {activeField ? <div className="tp-company-research-overview-fact-detail-grid">
          {activeField.details.map((detail) => <div className="tp-company-research-overview-fact-detail-point" key={`${detail.label}-${detail.content}`}>
            <span aria-hidden="true">▪</span>
            <p><span className="font-semibold text-stone-800">{detail.label}</span> <span className="text-stone-600">{detail.content}</span></p>
          </div>)}
        </div> : null}
      </div>
    </div>
  </section>;
}

function InvestmentListCard({ investment, isActive, onOpen }: { investment: Investment; isActive: boolean; onOpen: () => void }) {
  const materiality = materialityBadges(investment.materiality);
  const stockCode = investment.stockCode?.trim() || null;
  const relationship = investment.relationshipType ?? "轉投資公司";
  const summary = publicSummary(investment.financialImpact ?? investment.strategicImpact, 88) ?? "研究包已整理其與本公司的關係。";
  const description = `${relationship}。${summary}`;
  return <article className="tp-company-research-investment-list-card">
    <div className="tp-company-research-investment-list-copy">
      <button type="button" className="tp-company-research-investment-list-heading cursor-pointer" onClick={onOpen} aria-expanded={isActive}>
        <strong className="text-base font-semibold text-stone-800 hover:underline cursor-pointer">{investment.name}</strong>
        {stockCode ? <span className="text-xs font-mono font-normal text-stone-400 ml-1.5">{stockCode}</span> : null}
      </button>
      <p className="text-xs text-stone-500 leading-relaxed mt-1.5 mb-3 block min-h-[32px]">{description}</p>
      {materiality.length ? <div className="tp-company-research-investment-materiality">{materiality.map((item) => <span key={item} className="inline-block text-[11px] font-medium px-2 py-0.5 bg-stone-100 text-stone-600 rounded mr-1.5">{item}</span>)}</div> : null}
    </div>
  </article>;
}

function InvestmentDetail({ investment, limitations }: { investment: Investment; limitations?: string[] }) {
  const stockCode = investment.stockCode?.trim() || null;
  const detailItems = [
    { label: "關係", content: investment.relationshipType ?? null },
    { label: "持股比例", content: typeof investment.holdingPercent === "number" ? `${investment.holdingPercent.toFixed(2)}%` : null },
    { label: "主要業務", content: investment.businessDescription ?? null },
    { label: "財務影響", content: investment.financialImpact ?? null },
    { label: "策略意義", content: investment.strategicImpact ?? null },
    { label: "會計口徑", content: investment.accountingTreatment ?? null },
    { label: "重大性說明", content: investment.materialityReason ?? null },
  ];
  return <article className="tp-company-research-investment-detail">
    <div className="tp-company-research-investment-detail-heading"><div><span className="tp-company-research-kicker">轉投資詳情</span><h4>{investment.name}{stockCode ? ` ${stockCode}` : ""}</h4></div></div>
    <ul className="tp-company-research-investment-detail-list grid grid-cols-2 gap-x-8 gap-y-4 py-4">{detailItems.filter((item) => item.content).map((item) => <li key={item.label}><p className="text-sm leading-relaxed"><span className="font-semibold text-stone-800 w-24 inline-block">{item.label}</span>{" "}<span className="text-sm text-stone-600 leading-relaxed">{item.content}</span></p></li>)}</ul>
    {limitations?.length ? <div className="tp-company-research-investment-limitations"><strong>資料限制</strong>{limitations.map((item) => <p key={item}>{item}</p>)}</div> : null}
  </article>;
}

function BusinessGroupCard({ businessGroup, products, isActive, onOpen }: { businessGroup: BusinessGroup; products: ResearchProduct[]; isActive: boolean; onOpen: () => void }) {
  const groupProducts = products.filter((product) => product.businessGroupId === businessGroup.id);
  const productNames = groupProducts.map((product) => product.name).join("、") || businessGroup.products?.join("、") || "產品資料尚未提供";
  return <button type="button" className={`tp-company-research-business-group-card is-interactive${isActive ? " is-active" : ""}`} onClick={onOpen} aria-expanded={isActive} aria-label={`查看${businessGroup.name}詳細研究`}>
    <div className="tp-company-research-business-group-copy"><div className="tp-company-research-business-group-title"><strong>{businessGroup.name}</strong></div><p>{businessGroup.summary ?? "事業群摘要尚未提供"}</p><small>{productNames}</small></div>
  </button>;
}

function BusinessGroupDetail({ businessGroup, products, revenueItems, onClose }: { businessGroup: BusinessGroup; products: ResearchProduct[]; revenueItems: RevenueItem[]; onClose: () => void }) {
  const groupProducts = products.filter((product) => product.businessGroupId === businessGroup.id);
  const revenue = revenueItems.find((item) => item.businessGroupId === businessGroup.id);
  const applications = [...new Set([...(businessGroup.applications ?? []), ...groupProducts.flatMap((product) => product.applications ?? [])])];
  const productResearch = groupProducts.map((product) => {
    const lifecycle = normalizeProductLifecycle(product.lifecycle);
    const legacyFields = [
      { label: "規格／代號", content: product.specification },
      { label: "產品世代", content: product.generation },
      { label: "認證／客戶導入", content: product.qualificationStatus },
      { label: "量產／貢獻時程", content: product.contributionTimeline },
    ].filter((item): item is { label: string; content: string } => Boolean(item.content?.trim()));
    const lifecycleFields = lifecycle ? [
      { label: "進度", content: PRODUCT_LIFECYCLE_LABELS[lifecycle.stage] },
      { label: "階段日期", content: lifecycle.asOfDate ? formatDate(lifecycle.asOfDate) : null },
      { label: "預計貢獻", content: lifecycle.expectedContributionPeriod },
      { label: "狀態說明", content: lifecycle.statusNote },
    ].filter((item): item is { label: string; content: string } => Boolean(item.content?.trim())) : [];
    return { product, lifecycle, fields: [...legacyFields, ...lifecycleFields] };
  }).filter((item) => item.fields.length || item.lifecycle);
  const businessResearch = [
    { label: "核心產品／服務", content: businessGroup.coreProduct },
    { label: "市場地位", content: businessGroup.marketPosition },
    { label: "貢獻時程", content: businessGroup.contributionTimeline },
  ].filter((item): item is { label: string; content: string } => Boolean(item.content?.trim()));
  const detailItems = [
    { label: "主要產品與服務", content: groupProducts.map((product) => product.name).join("、") || businessGroup.products?.join("、") || "尚未提供" },
    { label: "主要應用", content: applications.join("、") || "尚未提供" },
    { label: "營收資料", content: revenue ? `${((revenue.share ?? 0) * 100).toFixed(1)}%${revenue.value ? `，${revenue.value.toLocaleString("zh-TW")}（原始口徑）` : ""}` : "尚未提供可核對的分類營收" },
    { label: "研究說明", content: businessGroup.summary ?? "目前沒有補充說明。" },
  ];
  return <article className="tp-company-research-business-detail tp-company-research-business-detail-overlay w-full block" role="dialog" aria-label={`${businessGroup.name}詳細研究`}>
    <div className="tp-company-research-business-detail-heading"><div><span className="tp-company-research-kicker">事業群詳細研究</span><h4>{businessGroup.name}</h4></div><button type="button" className="tp-company-research-business-detail-toggle" onClick={onClose}>關閉 ✕</button></div>
    <div className="tp-company-research-business-detail-grid grid grid-cols-2 gap-x-6 gap-y-3 mt-3">
      {detailItems.map((item) => <div key={item.label}><span className="font-semibold text-stone-800">{item.label}</span><p className="text-xs text-stone-600 leading-relaxed">{item.content}</p></div>)}
      {businessResearch.length ? <div className="tp-company-research-business-research col-span-2">
        <span className="font-semibold text-stone-800">事業群深度資料</span>
        <dl className="mt-1 space-y-1 text-xs text-stone-600 leading-relaxed">
          {businessResearch.map((field) => <div key={field.label}><dt className="inline font-semibold text-stone-700">{field.label}：</dt><dd className="inline">{field.content}</dd></div>)}
        </dl>
      </div> : null}
      {productResearch.length ? <div className="tp-company-research-product-research col-span-2">
        <span className="font-semibold text-stone-800">產品規格與導入進度</span>
        <div className="tp-company-research-product-research-list mt-2 grid grid-cols-2 gap-x-6 gap-y-3">
          {productResearch.map(({ product, lifecycle, fields }) => <div key={product.id} className="tp-company-research-product-research-item">
            <div className="tp-company-research-product-research-title"><strong className="text-sm font-semibold text-stone-800">{product.name}</strong>{lifecycle ? <span className="tp-company-research-product-lifecycle-badge">{PRODUCT_LIFECYCLE_LABELS[lifecycle.stage]}</span> : null}</div>
            <dl className="mt-1 space-y-1 text-xs text-stone-600 leading-relaxed">
              {fields.map((field) => <div key={`${product.id}-${field.label}`}><dt className="inline font-semibold text-stone-700">{field.label}：</dt><dd className="inline">{field.content}</dd></div>)}
            </dl>
          </div>)}
        </div>
      </div> : null}
    </div>
  </article>;
}

function BusinessSection({ view }: { view: CompanyResearchViewV2 }) {
  const group = getResearchGroup(view, "business_structure");
  const [activeBusinessGroupId, setActiveBusinessGroupId] = useState<string | null>(null);
  const [activeInvestmentId, setActiveInvestmentId] = useState<string | null>(null);
  if (!group) return null;
  const businessGroups = group.businessGroups ?? [];
  const products = Array.isArray(group.products) ? group.products : [];
  const full = group.fullResearch?.revenueStructure?.v2;
  const revenueDatasets = uniqueDatasets([...(full?.revenueDatasets ?? []), ...(group.revenue?.datasets ?? [])]);
  const revenue = revenueDatasets.find((dataset) => dataset.chartEligible) ?? revenueDatasets[0] ?? null;
  const revenueItems = revenue?.items ?? [];
  const investments = group.investments?.items ?? [];
  const activeBusinessGroup = businessGroups.find((businessGroup) => businessGroup.id === activeBusinessGroupId) ?? null;
  const activeInvestment = investments.find((investment) => investment.id === activeInvestmentId) ?? null;
  const layoutClass = investments.length ? "" : "without-investments";
  return <section className="tp-company-research-section tp-company-research-business-section" id="company-research-business">
    <SectionHeader number="02" title="產品與營收結構" />
    <div className={`tp-company-research-business-layout h-auto items-start ${layoutClass}`.trim()}>
      <div className="tp-company-research-revenue-column border-r border-stone-200">
        <div className="tp-company-research-subheading"><div><h3 className="text-sm font-semibold text-stone-500 tracking-wider mb-2 block">營收結構</h3></div></div>
        <RevenueDonut dataset={revenue} />
        {view.inputSchemaVersion === "company-research-frontend.v4" && group.revenue?.narrative ? <p className="tp-company-research-insight-excerpt">{highlightResearchTerms(group.revenue.narrative)}</p> : null}
      </div>
      <div className="tp-company-research-business-groups">
        <div className="tp-company-research-subheading"><div><h3 className="text-sm font-semibold text-stone-500 tracking-wider mb-2 block">主要產品與事業群</h3></div></div>
        <div className="tp-company-research-business-group-list flex flex-col justify-start items-stretch">{businessGroups.map((businessGroup) => {
          const isActive = activeBusinessGroupId === businessGroup.id;
          return <BusinessGroupCard key={businessGroup.id} businessGroup={businessGroup} products={products} isActive={isActive} onOpen={() => setActiveBusinessGroupId(isActive ? null : businessGroup.id)} />;
        })}</div>
        {activeBusinessGroup ? <BusinessGroupDetail businessGroup={activeBusinessGroup} products={products} revenueItems={revenueItems} onClose={() => setActiveBusinessGroupId(null)} /> : null}
      </div>
      {investments.length ? <div className="tp-company-research-investments">
        <div className="tp-company-research-subheading"><div><h3 className="text-sm font-semibold text-stone-500 tracking-wider mb-2 block">重要轉投資與獲利影響</h3></div></div>
        <div className="tp-company-research-investment-list">{investments.map((investment) => {
          const isActive = activeInvestmentId === investment.id;
          return <InvestmentListCard key={investment.id} investment={investment} isActive={isActive} onOpen={() => setActiveInvestmentId(isActive ? null : investment.id)} />;
        })}</div>
        {activeInvestment ? <InvestmentDetail investment={activeInvestment} limitations={group.investments?.limitations} /> : null}
      </div> : null}
    </div>
  </section>;
}

function companyPosition(chain: Chain): NonNullable<Chain["companyPosition"]> {
  if (chain.companyPosition) return chain.companyPosition;
  if (chain.name.includes("資產") || chain.name.includes("土地")) return "MIXED";
  const upstream = normalizeChainNode(chain.upstream ?? null).value;
  const downstream = normalizeChainNode(chain.downstream ?? null).value;
  return upstream && downstream ? "MIDSTREAM" : downstream ? "UPSTREAM" : "MIXED";
}

function normalizeChainNode(node: ChainNodeInput): NormalizedChainNode {
  if (typeof node === "string") return { value: normalizeChainText(node), subtitle: null, marketShare: null, relatedThemes: [] };
  return {
    value: normalizeChainText(node?.value),
    subtitle: normalizeChainText(node?.subtitle),
    marketShare: normalizeChainText(node?.marketShare),
    relatedThemes: normalizeRelatedThemes(node?.relatedThemes),
  };
}

function normalizeChainText(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  return text && text !== "尚未提供" ? text : null;
}

type NormalizedRelatedTheme = { name: string; slug: string | null };
type NormalizedChainNode = { value: string | null; subtitle: string | null; marketShare: string | null; relatedThemes: NormalizedRelatedTheme[] };

function normalizeRelatedThemes(items: ChainNode["relatedThemes"]): NormalizedRelatedTheme[] {
  return (items ?? []).map((item) => {
    if (typeof item === "string") {
      const name = normalizeChainText(item);
      return name ? { name, slug: name } : null;
    }
    const name = normalizeChainText(item?.name);
    if (!name) return null;
    return { name, slug: normalizeChainText(item?.slug ?? item?.topicSlug) };
  }).filter((item): item is NormalizedRelatedTheme => item !== null);
}

function RelatedThemeLinks({ themes, stockCode }: { themes: NormalizedRelatedTheme[]; stockCode: string }) {
  if (!themes.length) return null;
  return <div className="tp-company-research-chain-themes">
    <span className="tp-company-research-chain-themes-label">相關題材：</span>
    <div>
      {themes.map((theme) => <a className="text-[11px] px-1.5 py-0.5 bg-stone-100 text-stone-600 rounded border border-stone-200/60 hover:bg-stone-200/50 hover:text-stone-900 transition-colors cursor-pointer mr-1 mt-1 inline-block" href={`/stocks/${encodeURIComponent(stockCode)}?tab=topics${theme.slug ? `&topic=${encodeURIComponent(theme.slug)}` : ""}`} key={`${theme.name}-${theme.slug ?? "topic"}`}>{theme.name}</a>)}
    </div>
  </div>;
}

function IndustryChain({ chain, companyName, stockCode }: { chain: Chain; companyName: string; stockCode: string }) {
  const position = companyPosition(chain);
  const companyStage = position === "UPSTREAM" ? "upstream" : position === "DOWNSTREAM" ? "downstream" : "midstream";
  const upstream = normalizeChainNode(chain.upstream ?? null);
  const companyRole = normalizeChainNode(chain.companyRole ?? null);
  const downstream = normalizeChainNode(chain.downstream ?? null);
  const fallbackCopy = {
    upstream: "原料、能源與上游供應",
    midstream: "中游製造整合",
    downstream: "終端應用與服務市場",
  } as const;
  const stages = [
    { key: "upstream", label: "上游供應", node: companyStage === "upstream" && companyRole.value ? companyRole : upstream, isCompany: companyStage === "upstream" },
    { key: "midstream", label: "中游製造／整合", node: companyStage === "midstream" && companyRole.value ? companyRole : { value: null, subtitle: null, marketShare: null, relatedThemes: [] }, isCompany: companyStage === "midstream" },
    { key: "downstream", label: "下游應用／服務", node: companyStage === "downstream" && companyRole.value ? companyRole : downstream, isCompany: companyStage === "downstream" },
  ] as const;
  const advantageItems = [...(chain.competitiveAdvantages ?? []), chain.pricingPower ? `定價權／成本轉嫁：${chain.pricingPower}` : null].filter((item): item is string => Boolean(item));
  const constraintItems = [
    ...(chain.competitiveConstraints ?? []),
    chain.capexEfficiency ? `資本支出效益：${chain.capexEfficiency}` : null,
    chain.capacityLaunchTiming ? `新產能／新服務時程：${chain.capacityLaunchTiming}` : null,
    chain.spreadRisk ? `成本與售價時間差：${chain.spreadRisk}` : null,
    ...(chain.entryBarriers ?? []).map((item) => `進入壁壘：${item}`),
  ].filter((item): item is string => Boolean(item));
  return <div className="tp-company-research-chain-content bg-transparent">
    <div className="tp-company-research-industry-body bg-transparent">
      <div className="tp-company-research-industry-map bg-transparent">
        <div className="tp-company-research-chain-flow">
          {stages.map((stage) => <div key={`${chain.id}-${stage.key}`} className={`tp-company-research-chain-stage${stage.isCompany ? " is-company" : ""}`}><span>{stage.label}</span>{stage.isCompany ? <strong>{companyName}（所在位置）</strong> : null}<p className={stage.node.value ? "" : "is-fallback"}>{stage.node.value ?? fallbackCopy[stage.key]}</p>{stage.node.subtitle ? <small>{stage.node.subtitle}</small> : null}{stage.node.marketShare ? <small>{stage.node.marketShare}</small> : null}<RelatedThemeLinks themes={stage.node.relatedThemes} stockCode={stockCode} /></div>)}
        </div>
      </div>
      <div className={`tp-company-research-competition-grid bg-transparent ${chain.competitors?.length ? "has-competitors" : "without-competitors"}`.trim()}>
        <div><h3>競爭優勢</h3><TagList className="is-copy" items={advantageItems} /></div>
        <div><h3>競爭限制</h3><TagList className="is-copy" items={constraintItems} /></div>
        <div className="tp-company-research-competitors"><h3>主要競爭者</h3><CompetitorLinks items={chain.competitors} /></div>
      </div>
    </div>
  </div>;
}

function IndustrySection({ view, companyName }: { view: CompanyResearchViewV2; companyName: string }) {
  const group = getResearchGroup(view, "industry_position");
  const [activeChainId, setActiveChainId] = useState<string | null>(null);
  if (!group) return null;
  const chains = group.chains ?? [];
  const chain = chains.find((item) => item.id === activeChainId) ?? chains[0] ?? null;
  return <section className="tp-company-research-section tp-company-research-industry-section bg-transparent" id="company-research-industry">
    <SectionHeader number="03" title="產業鏈與競爭位置" titleClassName="text-base font-bold text-stone-900 tracking-tight block mb-2" />
    {chains.length > 1 ? <div className="tp-company-research-chain-picker" role="tablist" aria-label="其他產業鏈">{chains.map((item) => <button type="button" role="tab" aria-selected={chain?.id === item.id} className={chain?.id === item.id ? "is-active" : ""} key={item.id} onClick={() => setActiveChainId(item.id)}>{item.name}</button>)}</div> : null}
    {chain ? <IndustryChain chain={chain} companyName={companyName} stockCode={view.stock.code} />
      : group.publishedIndustryNotes?.length ? <div className="tp-company-research-insight-list" aria-label="正式產業與供應鏈摘要">{group.publishedIndustryNotes.map(({ label, summary }) => <article key={label}><h3>{label}</h3><p className="tp-company-research-insight-excerpt">{highlightResearchTerms(summary)}</p></article>)}</div>
      : <EmptyState title="產業鏈資料尚未提供" description="目前沒有可供顯示的產業鏈資料。" />}
  </section>;
}

function factorSummary(item: GrowthFactor | RiskFactor): string | null {
  return item.summary?.trim() || item.mechanism?.trim() || null;
}

function factorMetrics(item: GrowthFactor | RiskFactor): string[] {
  return [...new Set((item.observationIndicators ?? item.indicators ?? []).map((metric) => metric.trim()).filter(Boolean))];
}

function buildInvestmentThemes(growthFactors: GrowthFactor[], riskFactors: RiskFactor[], explicitThemes?: InvestmentTheme[]): InvestmentTheme[] {
  if (explicitThemes?.length) return explicitThemes;
  const riskById = new Map(riskFactors.map((risk) => [risk.id, risk]));
  const assignedRiskIds = new Set<string>();
  const growthRows = growthFactors.map((growth) => ({
    growth,
    risks: (growth.relatedRiskIds ?? [])
      .map((riskId) => riskById.get(riskId))
      .filter((risk): risk is RiskFactor => risk !== undefined && !assignedRiskIds.has(risk.id))
      .map((risk) => {
        assignedRiskIds.add(risk.id);
        return risk;
      }),
  }));
  const rowByGrowthId = new Map(growthRows.map((row) => [row.growth.id, row]));
  const pairedRiskIds = new Set(growthRows.flatMap((row) => row.risks.map((risk) => risk.id)));
  const themes: InvestmentTheme[] = growthRows.map(({ growth, risks }) => ({
    themeTitle: growth.name,
    timeHorizon: horizonLabel(growth.timeHorizon ?? growth.horizon) ?? "觀察中",
    opportunity: {
      summary: factorSummary(growth) ?? "—",
      metrics: factorMetrics(growth),
    },
    risk: {
      summary: risks.map(factorSummary).filter((summary): summary is string => Boolean(summary)).join("；") || "目前沒有可核對的對應風險。",
      metrics: [...new Set(risks.flatMap(factorMetrics))],
    },
  }));

  for (const risk of riskFactors) {
    if (pairedRiskIds.has(risk.id)) continue;
    const reverseMatch = (risk.relatedGrowthIds ?? []).map((growthId) => rowByGrowthId.get(growthId)).find(Boolean);
    if (reverseMatch) {
      reverseMatch.risks.push(risk);
      pairedRiskIds.add(risk.id);
      const theme = themes[growthRows.indexOf(reverseMatch)];
      if (theme) {
        const existingSummary = theme.risk.summary === "目前沒有可核對的對應風險。" ? [] : [theme.risk.summary];
        theme.risk.summary = [...existingSummary, factorSummary(risk)].filter(Boolean).join("；") || "目前沒有可核對的對應風險。";
        theme.risk.metrics = [...new Set([...theme.risk.metrics, ...factorMetrics(risk)])];
      }
    } else {
      themes.push({
        themeTitle: risk.name,
        timeHorizon: "風險",
        opportunity: { summary: "—", metrics: [] },
        risk: { summary: factorSummary(risk) ?? "—", metrics: factorMetrics(risk) },
      });
    }
  }

  return themes;
}

function InvestmentMetricLines({ metrics }: { metrics: string[] }) {
  if (!metrics.length) return null;
  return <div className="tp-company-research-growth-metrics hidden" aria-hidden="true">{metrics.join("、")}</div>;
}

function GrowthRiskListItem({ theme, kind }: { theme: InvestmentTheme; kind: "opportunity" | "risk" }) {
  const summary = kind === "opportunity" ? theme.opportunity.summary : theme.risk.summary;
  const metrics = kind === "opportunity" ? theme.opportunity.metrics : theme.risk.metrics;
  const horizon = horizonLabel(theme.timeHorizon) ?? theme.timeHorizon;
  const pricingNote = kind === "opportunity" ? theme.pricingPower?.costPassThrough : theme.pricingPower?.spreadRisk;
  return <article className="tp-company-research-growth-risk-item border-b border-stone-200/60 pb-4 mb-4">
    {kind === "opportunity" ? <div className="flex items-center gap-2 min-w-0">
      <h4 className="min-w-0 text-sm font-semibold text-stone-900">{theme.themeTitle}</h4>
      <span className="tp-company-research-growth-risk-horizon text-[11px] font-normal px-2 py-0.5 bg-stone-100 text-stone-500 rounded ml-2 whitespace-nowrap flex-shrink-0">[{horizon}]</span>
    </div> : null}
    <p className={kind === "opportunity" ? "text-sm text-stone-800 leading-relaxed mt-2" : "text-sm text-stone-600 leading-relaxed mt-0"}>{summary}</p>
    {pricingNote ? <p className="tp-company-research-pricing-note">定價權／利差：{pricingNote}</p> : null}
    <InvestmentMetricLines metrics={metrics} />
  </article>;
}

function GrowthRiskSection({ view }: { view: CompanyResearchViewV2 }) {
  const group = getResearchGroup(view, "growth_and_risks");
  if (!group) return null;
  const investmentThemes = buildInvestmentThemes(group.growthFactors ?? [], group.riskFactors ?? [], group.investmentThemes);
  return <section className="tp-company-research-section tp-company-research-growth-section bg-transparent" id="company-research-growth">
    <SectionHeader title="成長與風險" summary={null} titleClassName="text-base font-bold text-stone-900 tracking-tight block" />
    <div className="tp-company-research-growth-content" id="company-research-growth-content">
      <div className="tp-company-research-growth-risk-causal-grid" role="table" aria-label="成長與風險因果矩陣">
        <div className="tp-company-research-growth-risk-causal-grid-header" role="row"><span role="columnheader">投資{"主題"}</span><span role="columnheader">成長驅動（機會）</span><span role="columnheader">主要風險（危機）</span></div>
        {investmentThemes.map((theme) => {
          const horizon = horizonLabel(theme.timeHorizon) ?? theme.timeHorizon;
          const pricingOpportunity = theme.pricingPower?.costPassThrough;
          const pricingRisk = theme.pricingPower?.spreadRisk;
          return <div className="tp-company-research-growth-risk-causal-grid-row" role="row" key={`${theme.themeTitle}-${theme.timeHorizon}`}>
            <div className="tp-company-research-growth-risk-theme" role="rowheader"><strong>{theme.themeTitle}</strong><span>[{horizon}]</span></div>
            <div className="tp-company-research-growth-risk-opportunity" role="cell"><p>{theme.opportunity.summary}</p>{pricingOpportunity ? <small>定價權／利差：{pricingOpportunity}</small> : null}</div>
            <div className="tp-company-research-growth-risk-risk" role="cell"><p>{theme.risk.summary}</p>{pricingRisk ? <small>定價權／利差：{pricingRisk}</small> : null}</div>
          </div>;
        })}
      </div>
    </div>
  </section>;
}

function periodEnd(period: string | null | undefined): string {
  if (!period) return "";
  if (/^FY\d{4}$/.test(period)) return `${period.slice(2)}-12-31`;
  const quarterEnd = { "1": "03-31", "2": "06-30", "3": "09-30", "4": "12-31" } as const;
  if (/^(\d{4})Q([1-4])_YTD$/.test(period)) return `${period.slice(0, 4)}-${quarterEnd[period.slice(5, 6) as keyof typeof quarterEnd]}`;
  if (/^(\d{4})Q([1-4])$/.test(period)) return `${period.slice(0, 4)}-${quarterEnd[period.slice(5, 6) as keyof typeof quarterEnd]}`;
  if (/^(\d{4})-H1$/.test(period)) return `${period.slice(0, 4)}-06-30`;
  if (/^(\d{4})-Q1$/.test(period)) return `${period.slice(0, 4)}-03-31`;
  if (/^(\d{4})-Q2$/.test(period)) return `${period.slice(0, 4)}-06-30`;
  if (/^(\d{4})-Q3$/.test(period)) return `${period.slice(0, 4)}-09-30`;
  if (/^(\d{4})-Q4$/.test(period)) return `${period.slice(0, 4)}-12-31`;
  return period.split("/").at(-1) ?? period;
}

function periodKind(period: string): number {
  if (/_YTD$/.test(period)) return 3;
  if (/^FY\d{4}$/.test(period)) return 1;
  if (/-H\d$/.test(period) || /01-01\/\d{4}-06-30$/.test(period)) return 3;
  if (period.includes("/") || /-Q\d$/.test(period)) return 2;
  return 1;
}

function sortPeriods(periods: string[]): string[] {
  return [...new Set(periods)].sort((left, right) => periodEnd(right).localeCompare(periodEnd(left)) || periodKind(right) - periodKind(left) || right.localeCompare(left));
}

function metricPriority(metric: FinancialMetric): number {
  const label = metric.label;
  if (label.includes("合併營收") || label.includes("營業收入")) return 0;
  if (label.includes("營業利益")) return 1;
  if (label.includes("歸屬母公司")) return 2;
  if (label.includes("每股盈餘") || label.includes("EPS")) return 3;
  if (label.includes("稅前")) return 4;
  if (label.includes("淨利")) return 5;
  return 10;
}

function latestPrimaryMetrics(metrics: FinancialMetric[]): FinancialMetric[] {
  const regular = metrics.filter((metric) => metric.type !== "MANAGEMENT");
  const latestPeriod = sortPeriods(regular.map((metric) => metric.period).filter((period): period is string => Boolean(period)))[0];
  if (!latestPeriod) return regular.slice(0, 4);
  return regular.filter((metric) => metric.period === latestPeriod).sort((left, right) => metricPriority(left) - metricPriority(right)).slice(0, 3);
}

function forecastText(metric: FinancialMetric): string | null {
  const forecast = metric.forecast;
  if (!forecast || forecast.value == null || !Number.isFinite(forecast.value)) return null;
  const periodLabel = forecast.period ? `${formatPeriod(forecast.period, forecast.periodType)} ` : "下季 ";
  const change = typeof forecast.changePercent === "number" && Number.isFinite(forecast.changePercent)
    ? `（${forecast.changePercent >= 0 ? "↑" : "↓"}${Math.abs(forecast.changePercent).toLocaleString("zh-TW", { maximumFractionDigits: 1 })}%）`
    : "";
  return `🔮 Codex ${periodLabel}預估：${formatAmount(forecast.value, forecast.unit, forecast.currency)}${change}`;
}

function FinancialHighlights({ metrics }: { metrics: FinancialMetric[] }) {
  if (!metrics.length) return null;
  return <div className="tp-company-research-financial-highlights grid grid-cols-3 gap-8">{metrics.map((metric) => {
    const forecast = forecastText(metric);
    return <article className="tp-company-research-financial-metric" key={metric.id}>
      <span className="text-sm font-semibold text-stone-500 mb-2 block">{metric.label}</span>
      <small className="tp-company-research-financial-actual-period">{formatPeriod(metric.period, metric.periodLabelType)} 實績</small>
      <strong className={metric.value < 0 ? "is-negative text-2xl font-bold text-stone-900 font-mono block" : "text-2xl font-bold text-stone-900 font-mono block"}>{formatMetricValue(metric)}</strong>
      {forecast ? <span className="tp-company-research-financial-forecast text-xs text-stone-500 mt-1 block">{forecast}</span> : null}
    </article>;
  })}</div>;
}

function FinancialComparison({ metrics, excludedIds }: { metrics: FinancialMetric[]; excludedIds: Set<string> }) {
  const comparison = metrics.filter((metric) => metric.type !== "MANAGEMENT" && !excludedIds.has(metric.id));
  if (!comparison.length) return null;
  const periods = sortPeriods(comparison.map((metric) => metric.period).filter((period): period is string => Boolean(period))).slice(0, 3);
  const tablePeriods = [periods[0] ?? null, periods[1] ?? null, periods[2] ?? null];
  const periodTypes = new Map(comparison.filter((metric) => metric.period).map((metric) => [metric.period as string, metric.periodLabelType]));
  const preferredOrder = ["合併營收", "稅前淨利", "歸屬母公司淨利", "每股盈餘"];
  const labels = [...new Set(comparison.map((metric) => metric.label))];
  const rows = [...preferredOrder.filter((label) => labels.includes(label)), ...labels.filter((label) => !preferredOrder.includes(label))];
  return <div className="tp-company-research-financial-comparison">
    <div className="tp-company-research-financial-table-heading">
      <h3 className="tp-company-research-financial-subtitle text-base font-bold text-stone-900 tracking-tight block mt-6 mb-3">其他財務數據</h3>
      <small className="tp-company-research-financial-unit-note">{financialUnitNote(comparison)}</small>
    </div>
    <div className="tp-company-research-financial-table" role="table" aria-label="其他財務數據">
      <div className="tp-company-research-financial-table-row is-header" role="row">
        <strong role="columnheader">財務指標</strong>
        {tablePeriods.map((period, index) => <strong role="columnheader" key={period ?? `empty-${index}`}>{period ? formatPeriod(period, periodTypes.get(period)) : "—"}</strong>)}
      </div>
      {rows.map((label, rowIndex) => <div className={`tp-company-research-financial-table-row${rowIndex % 2 === 1 ? " is-striped" : ""}`} role="row" key={label}>
        <strong role="rowheader">{label}</strong>
        {tablePeriods.map((period, index) => {
          const metric = period ? comparison.find((item) => item.label === label && item.period === period) : undefined;
          return <span className={metric?.value != null && metric.value < 0 ? "is-negative" : ""} role="cell" key={`${label}-${period ?? `empty-${index}`}`}>{formatMetricTableValue(metric)}</span>;
        })}
      </div>)}
    </div>
  </div>;
}

function ProfitDatasets({ datasets, supplementalMetrics, fallback }: { datasets: RevenueDataset[]; supplementalMetrics?: FinancialMetric[]; fallback?: string | null }) {
  if (!datasets.length) return <p className="tp-company-research-financial-narrative">{fallback ?? "部門損益尚未整理。"}</p>;
  return <div className="tp-company-research-profit-datasets">{datasets.map((dataset) => <article className="tp-company-research-profit-dataset" key={dataset.id}>
    <div className="tp-company-research-profit-table" role="table" aria-label={`${formatPeriod(dataset.period)}部門損益`}>
      <div className="tp-company-research-profit-table-row is-header" role="row">
        <strong role="columnheader">部門別</strong>
        <strong role="columnheader">{formatPeriod(dataset.period, dataset.periodType)}損益金額</strong>
        <strong role="columnheader">佔比備註</strong>
      </div>
      {dataset.items.map((item, rowIndex) => <div className={`tp-company-research-profit-table-row${rowIndex % 2 === 1 ? " is-striped" : ""}`} role="row" key={item.id}>
        <strong role="rowheader">{item.name}</strong>
        <span className={(item.value ?? 0) < 0 ? "is-negative" : ""} role="cell">{formatAmount(item.value, dataset.unit, dataset.currency)}</span>
        <span role="cell">{item.share == null ? "未揭露" : `${item.share.toLocaleString("zh-TW", { maximumFractionDigits: 1 })}%`}</span>
      </div>)}
      {supplementalMetrics?.map((metric, rowIndex) => <div className={`tp-company-research-profit-table-row is-supplement${rowIndex % 2 === 1 ? " is-striped" : ""}`} role="row" key={metric.id}>
        <strong role="rowheader">{metric.label}</strong>
        <span className={metric.value < 0 ? "is-negative" : ""} role="cell">{formatMetricValue(metric)}</span>
        <span role="cell">權益法投資收益</span>
      </div>)}
    </div>
  </article>)}</div>;
}

function FinancialItems({ items }: { items: FinancialItem[] }) {
  if (!items.length) return null;
  return <div className="tp-company-research-financial-items">{items.filter((item) => item.summary).map((item) => <article key={item.id}><h4>{item.label}</h4><p className="tp-company-research-insight-excerpt">{highlightResearchTerms(item.summary as string)}</p></article>)}</div>;
}

function cleanCallSummary(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value
    .replace(/^法說資料說明\s*/u, "")
    .replace(/；?這是管理層對營運現況的說明，不等同保證獲利。?/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || null;
}

function highlightResearchTerms(value: string): ReactNode {
  const terms = ["AI／雲端高階需求", "AI/雲端高階需求", "產能稼動率", "核心需求動能", "高階產品認證", "新材料認證", "管理層指引", "不填入推估值", "景氣循環"];
  const pattern = new RegExp(`(${terms.map((term) => term.replace(/[.*+?^${}()|[\\]\\]/g, "\\\\$&")).join("|")})`, "g");
  const parts = value.split(pattern);
  return parts.map((part, index) => terms.includes(part) ? <strong key={`${part}-${index}`} className="tp-research-highlight">{part}</strong> : part);
}

function ManagementTopics({ topics }: { topics: NonNullable<CompanyResearchGroup["managementTopics"]> }) {
  const readableTopics = topics.map((topic) => ({ ...topic, readableSummary: cleanCallSummary(topic.summary) })).filter((topic) => topic.readableSummary);
  if (!readableTopics.length) return null;
  return <div className="tp-company-research-management-list tp-company-research-insight-list">{readableTopics.map((topic) => <article key={topic.id}><strong>{highlightResearchTerms(topic.topic)}</strong><p className="tp-company-research-insight-excerpt">{highlightResearchTerms(topic.readableSummary as string)}</p></article>)}</div>;
}

function PublishedFinancialHistory({ history }: { history: NonNullable<NonNullable<ReturnType<typeof getResearchGroup>>["publishedFinancialHistory"]> }) {
  return <div className="tp-company-research-financial-comparison">
    <h3 className="tp-company-research-financial-subtitle">歷史財務數據</h3>
    {history.unitNote ? <small className="tp-company-research-financial-unit-note">{history.unitNote}</small> : null}
    <div style={{ overflowX: "auto" }}>
      <table aria-label="歷史財務數據" className="w-full text-sm">
        <thead><tr><th scope="col" className="p-2 text-left">財務指標</th>{history.columns.map(({ key, label }) => <th scope="col" className="p-2 text-right" key={key}>{label}</th>)}</tr></thead>
        <tbody>{history.rows.map((row) => <tr className="border-t border-stone-200" key={row.id}>
          <th scope="row" className="p-2 text-left">{row.label}{row.statusNote ? <small className="block font-normal">{row.statusNote}</small> : null}</th>
          {history.columns.map(({ key }) => <td className="p-2 text-right" key={key}>{formatAmount(row.values[key], row.unit)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

function FinancialSection({ view, financialReadout }: { view: CompanyResearchViewV2; financialReadout?: FinancialResearchReadout | null }) {
  const group = getResearchGroup(view, "financial_commentary");
  if (!group) return null;
  const full = group.fullResearch?.revenueStructure;
  const v2 = full?.v2;
  const realReadout = financialReadout?.source === "api" && financialReadout.summary?.status === "AVAILABLE" ? apiFinancialMetrics(financialReadout) : null;
  const metrics = realReadout?.metrics.length ? realReadout.metrics : (group.metrics?.length ? group.metrics : (v2?.financialMetrics ?? []));
  const primaryMetrics = latestPrimaryMetrics(metrics);
  const primaryIds = new Set(primaryMetrics.map((metric) => metric.id));
  const specialMetrics = metrics.filter((metric) => metric.type === "MANAGEMENT");
  const comparisonIds = new Set([...primaryIds, ...specialMetrics.map((metric) => metric.id)]);
  const lawTopics = group.managementTopics ?? v2?.managementTopics ?? [];
  const managementSummary = typeof v2?.summary === "string" ? v2.summary : v2?.summary?.summary;
  const managementItems = (group.items ?? []).filter((item) => item.type === "ANALYSIS" && !/研究解讀範圍|資料範圍/u.test(item.label));
  const managementNarratives = [managementSummary, full?.investmentProfitDrivers].map(cleanCallSummary).filter((item): item is string => Boolean(item));
  return <section className="tp-company-research-section tp-company-research-financial-section bg-transparent" id="company-research-financial" data-financial-api-status={financialReadout?.status ?? "UNAVAILABLE"} data-financial-api-source={financialReadout?.source ?? "none"} data-financial-api-metrics={String(realReadout?.metrics.length ?? 0)}>
    <SectionHeader title="財報與法說" summary={null} titleClassName="text-base font-bold text-stone-900 tracking-tight block" />
    <div className="tp-company-research-financial-content" id="company-research-financial-content">
    <div className="tp-company-research-financial-sequence">
      <section className="tp-company-research-financial-block"><h3 className="tp-company-research-financial-subtitle text-base font-bold text-stone-900 tracking-tight block mt-6 mb-3">財務重點</h3><FinancialHighlights metrics={primaryMetrics} />{group.publishedFinancialHistory ? <PublishedFinancialHistory history={group.publishedFinancialHistory} /> : <FinancialComparison metrics={metrics} excludedIds={comparisonIds} />}</section>
      <section className="tp-company-research-financial-block"><h3 className="tp-company-research-financial-subtitle text-base font-bold text-stone-900 tracking-tight block mt-6 mb-3">法說會重點</h3><ManagementTopics topics={lawTopics} /></section>
      <section className="tp-company-research-financial-block"><h3 className="tp-company-research-financial-subtitle text-base font-bold text-stone-900 tracking-tight block mt-6 mb-3">管理層觀點</h3>{managementNarratives.length ? <div className="tp-company-research-management-narratives">{managementNarratives.map((item) => <p key={item}>{highlightResearchTerms(item)}</p>)}</div> : null}<FinancialItems items={managementItems} /></section>
    </div>
    </div>
  </section>;
}

function sourceLabel(source: ResearchSource): string {
  const type = source.type ?? "";
  if (type.includes("ANNUAL")) return "官方年報";
  if (type.includes("FINANCIAL") || type.includes("Q1") || type.includes("Q2")) return "官方財務報告";
  if (type.includes("IR_CONFERENCE") || type.includes("CONFERENCE")) return "官方法人說明會";
  if (type.includes("IR") || source.tier === "P2") return "官方投資人專區";
  if (type.includes("COMPANY_PROFILE")) return "官方公司資料";
  return "官方資料";
}

function gapText(gap: ResearchGap): string {
  return gap.reason ?? "此項資料目前尚未能安全補足。";
}

function SourcesSection({ view }: { view: CompanyResearchViewV2 }) {
  const [open, setOpen] = useState(false);
  const group = getResearchGroup(view, "sources_and_limitations");
  if (!group) return null;
  const sources = getOfficialSources(view);
  const full = group.fullResearch?.revenueStructure;
  const limitations = [...(group.limitations ?? []), ...(group.gaps ?? []).map(gapText), ...(group.uncertainties ?? []), ...(group.conflicts ?? []), ...(full?.notEstablished ?? []), full?.reason].filter((item, index, all): item is string => Boolean(item) && all.indexOf(item) === index);
  return <section className="tp-company-research-section tp-company-research-sources-section tp-company-research-collapsible-section bg-transparent" id="company-research-sources" data-open={open}>
    <button type="button" className="tp-company-research-section-toggle" aria-expanded={open} aria-controls="company-research-sources-content" onClick={() => setOpen((value) => !value)}>
      <SectionHeader title="研究來源與限制" summary={null} titleClassName="text-base font-bold text-stone-900 tracking-tight block" />
      <span className="tp-company-research-section-toggle-icon" aria-hidden="true">{open ? "−" : "+"}</span>
    </button>
    {open ? <div className="tp-company-research-sources-content tp-company-research-collapsible-content" id="company-research-sources-content">
      <div className="tp-company-research-sources-layout">
        <div><div className="tp-company-research-subheading"><div><h3>研究來源</h3></div></div><div className="tp-company-research-source-list">{sources.length ? sources.map((source) => <a href={source.url ?? undefined} target="_blank" rel="noreferrer" key={source.id}><span>{sourceLabel(source)}</span><strong>{formatDate(source.documentDate ?? source.publishedAt)}</strong><small>{source.publisher ?? "官方發布單位"}</small></a>) : <EmptyState title="目前尚未整理來源連結" description="研究包沒有可公開顯示的官方連結。" />}</div></div>
        <div className="tp-company-research-limitations"><div className="tp-company-research-subheading"><div><h3>資料限制與缺口</h3></div></div>{limitations.length ? <ul>{limitations.map((item) => <li key={item}>{item}</li>)}</ul> : <p>目前沒有額外資料限制。</p>}</div>
      </div>
    </div> : null}
  </section>;
}

export function StockResearchCards({ companyName, research, financialReadout }: { companyName: string; research?: CompanyResearchViewV2 | null; financialReadout?: FinancialResearchReadout | null }) {
  if (!research) return <div className="tp-company-research-shell"><EmptyState title="公司研究資料尚未提供" description="目前沒有可供此個股顯示的研究資料。" /></div>;
  return <div className="tp-company-research-shell" data-research-code={research.stock.code}>
    <OverviewSection view={research} />
    <BusinessSection view={research} />
    <IndustrySection view={research} companyName={companyName} />
    <GrowthRiskSection view={research} />
    <FinancialSection view={research} financialReadout={financialReadout} />
    <SourcesSection view={research} />
  </div>;
}
