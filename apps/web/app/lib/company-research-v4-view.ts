import { getFormalApiBaseUrl } from "./stock-api";
import { getPreviewStockResearch, type CompanyResearchViewV2, type CompanyResearchGroup, type FinancialMetric, type RevenueDataset } from "./stock-research-preview";

type RevenueMixRow = { category: string; value: number | null; unit: string | null; share: number | null };

export type CompanyResearchV4 = {
  stockCode: string;
  contractVersion: string;
  displayName: string | null;
  researchAsOf: string | null;
  publicationStatus: "PUBLISHED" | "UNPUBLISHED" | "NOT_CONNECTED" | "BLOCKED";
  overviewData?: Record<string, { shortDesc?: string | null } | undefined> | null;
  sections?: Record<string, { summary?: string | null } | undefined> & {
    customersAndChannels?: {
      summary?: string | null;
      customerConcentration?: {
        period?: string | null;
        largestCustomerRevenueShare?: number | null;
        unit?: string | null;
        statusNote?: string | null;
      };
    };
    financialPerformance?: {
      summary?: string | null;
      annualSnapshot?: {
        period?: string | null;
        unit?: string | null;
        revenue?: number | null;
        operatingIncome?: number | null;
        pretaxIncome?: number | null;
        netIncome?: number | null;
        operatingCashFlow?: number | null;
        statusNote?: string | null;
      };
    };
    productsAndMarket?: {
      summary?: string | null;
      revenueMixPeriod?: string | null;
      annualRevenueMixPeriod?: string | null;
      revenueMix?: RevenueMixRow[];
      annualRevenueMix?: RevenueMixRow[];
      currentProductsAndServices?: string[];
    };
  } | null;
  investmentThemes: Array<{
    themeTitle: string;
    timeHorizon: string | null;
    opportunity?: { summary: string | null; metrics: string[] };
    risk?: { summary: string | null; metrics: string[] };
  }>;
  operatingMatrix: Array<{
    name: string;
    revenue?: { value: number | null; unit: string | null; period: string | null; statusNote: string | null; share?: number | null };
    profit?: { value: number | null; unit: string | null; period: string | null; statusNote: string | null; share?: number | null };
    products?: Array<{
      name: string;
      lifecycle?: string | null;
      specification?: string | null;
      generation?: string | null;
      qualificationStatus?: string | null;
      contributionTimeline?: string | null;
      applications?: string[];
    }>;
    applications?: string[];
  }>;
  finance?: {
    forecast?: {
      forwardEps: number | null;
      unit: string | null;
      epsTrend: string | null;
      forecastStatus: string | null;
      modelMethod: string | null;
      statusNote: string | null;
    };
    valuation?: {
      valuationMethod: string | null;
      currentPrice: number | null;
      valuationStatus: string | null;
      valuationDisplay: string | null;
      peBands: { cheap: number | null; fair: number | null; expensive: number | null };
      statusNote: string | null;
    };
    historicalTable?: {
      unitNote?: string | null;
      headers?: Array<{ key: string | null; label: string | null }>;
      rows?: Array<{
        metricKey: string | null;
        label: string | null;
        unit: string | null;
        values: Record<string, number | null>;
        statusNote?: string | null;
      }>;
    };
    segmentPerformanceTable?: {
      period?: string | null;
      basis?: string | null;
      rows?: Array<{ segmentName: string; metricValue: number | null; unit: string | null; isNegative: boolean }>;
    };
  } | null;
  limitationsZhTw: string[];
};



const oldCodes = new Set(["1303", "1314", "1319"]);
const present = (v?: string | null): v is string => Boolean(v?.trim());

function revenueDataset(id: string, period: string | null | undefined, rows: RevenueMixRow[] | undefined, annual?: { period?: string | null; unit?: string | null; revenue?: number | null }): RevenueDataset | null {
  if (!present(period) || !rows?.length || rows.some((row) => !present(row.category) || typeof row.value !== "number" || !Number.isFinite(row.value) || row.value < 0)) return null;
  const unit = rows[0].unit;
  if (!present(unit) || rows.some((row) => row.unit !== unit)) return null;
  const shares = rows.map((row) => row.share);
  const chartEligible = shares.every((share): share is number => typeof share === "number" && Number.isFinite(share) && share >= 0 && share <= 1)
    && Math.abs(shares.reduce<number>((sum, share) => sum + (share ?? 0), 0) - 1) <= 0.005;
  return {
    id, period, unit, chartEligible,
    total: annual?.period === period && annual.unit === unit && typeof annual.revenue === "number" && Number.isFinite(annual.revenue)
      ? annual.revenue : null,
    items: rows.map((row, index) => ({ id: id + "-" + index, name: row.category, value: row.value as number, share: row.share })),
  };
}

function financialHistory(table: NonNullable<CompanyResearchV4["finance"]>["historicalTable"]): CompanyResearchGroup["publishedFinancialHistory"] {
  const columns = (table?.headers ?? []).flatMap((header) =>
    present(header.key) && header.key !== "metric" && present(header.label) ? [{ key: header.key, label: header.label }] : []);
  const rows = (table?.rows ?? []).flatMap((row, index) => present(row.label) ? [{
    id: (row.metricKey ?? "metric") + "-" + index, label: row.label, unit: row.unit,
    values: Object.fromEntries(columns.map(({ key }) => {
      const value = row.values?.[key];
      return [key, typeof value === "number" && Number.isFinite(value) ? value : null];
    })), statusNote: row.statusNote,
  }] : []);
  if (!columns.length || !rows.some((row) => Object.values(row.values).some((value) => value !== null))) return undefined;
  return { columns, rows, unitNote: table?.unitNote };
}

export function researchViewFor(code: string, data: CompanyResearchV4 | null): CompanyResearchViewV2 | null {
  if (!data || data.stockCode !== code || data.contractVersion !== "company-research-frontend.v4" || data.publicationStatus !== "PUBLISHED") {
    return oldCodes.has(code) && (!data || (data.stockCode === code && (data.publicationStatus === "NOT_CONNECTED" || data.publicationStatus === "UNPUBLISHED")))
      ? getPreviewStockResearch(code) : null;
  }
  return projectCompanyResearchV4(code, data);
}

/** Shared presentation of a V4 envelope. Public callers still require PUBLISHED. */
export function privateResearchPreviewViewFor(
  code: string, data: (CompanyResearchV4 & { previewOnly?: boolean }) | null,
): CompanyResearchViewV2 | null {
  if (!data || data.stockCode !== code || data.contractVersion !== "company-research-frontend.v4"
      || data.publicationStatus !== "UNPUBLISHED" || data.previewOnly !== true) return null;
  return projectCompanyResearchV4(code, data);
}

function projectCompanyResearchV4(code: string, data: CompanyResearchV4): CompanyResearchViewV2 {
  const sections = data.sections;
  const overview = data.overviewData;
  const business = sections?.productsAndMarket;
  const annual = sections?.financialPerformance?.annualSnapshot;
  const focus = data.investmentThemes ?? [];
  const operating = data.operatingMatrix ?? [];
  const metrics: FinancialMetric[] = [];
  const addMetric = (id: string, label: string, value?: number | null, unit?: string | null, period?: string | null) => {
    if (typeof value === "number" && Number.isFinite(value)) metrics.push({ id, label, value, unit, period });
  };
  addMetric("revenue", "營收", annual?.revenue, annual?.unit, annual?.period);
  addMetric("operating_income", "營業利益", annual?.operatingIncome, annual?.unit, annual?.period);
  addMetric("pretax_income", "稅前淨利", annual?.pretaxIncome, annual?.unit, annual?.period);
  addMetric("net_income", "淨利", annual?.netIncome, annual?.unit, annual?.period);
  addMetric("operating_cash_flow", "營業現金流", annual?.operatingCashFlow, annual?.unit, annual?.period);
  const currentMix = revenueDataset("v4-revenue", business?.revenueMixPeriod, business?.revenueMix, annual);
  const annualMix = revenueDataset("v4-annual-revenue", business?.annualRevenueMixPeriod, business?.annualRevenueMix, annual);
  const revenue = {
    datasets: [currentMix, annualMix].filter((value): value is RevenueDataset => value !== null),
    narrative: business?.summary,
  };
  const industryNotes = [
    { label: "競爭位置", summary: sections?.competitionAndPosition?.summary },
    { label: "客戶與通路", summary: sections?.customersAndChannels?.summary },
    { label: "產能與供應", summary: sections?.capacityAndSupply?.summary },
    { label: "合約與在手訂單", summary: sections?.contractsAndBacklog?.summary },
  ].flatMap(({ label, summary }) => present(summary) ? [{ label, summary }] : []);
  return {
    schemaVersion: "company-research-view.v2",
    inputSchemaVersion: data.contractVersion,
    researchId: (data.publicationStatus === "PUBLISHED" ? "formal-v4-" : "private-preview-v4-") + code,
    stock: { code, nameZh: data.displayName ?? code },
    researchAsOf: data.researchAsOf,
    publicationStatus: data.publicationStatus,
    groups: [
      { id: "company_overview", title: "公司介紹", summary: sections?.companyAndBusiness?.summary,
        positioning: sections?.companyAndBusiness?.summary ?? overview?.businessModel?.shortDesc,
        operatingModel: overview?.businessModel?.shortDesc, coreBusiness: overview?.coreBusiness?.shortDesc,
        products: overview?.mainProducts?.shortDesc, industryRole: overview?.industryRole?.shortDesc,
        coreObservation: overview?.coreBusiness?.shortDesc, updatedAt: data.researchAsOf },
      { id: "business_structure", title: "營運結構", summary: business?.summary, revenue,
        products: (business?.currentProductsAndServices ?? []).map((name, i) => ({ id: "v4-product-" + i, name })),
        businessGroups: operating.map((g, i) => ({
          id: "v4-operating-" + i, name: g.name, products: g.products?.map(p => p.name), applications: g.applications,
          summary: [g.revenue?.statusNote, g.profit?.statusNote].filter(present).join("；") || null,
        })) },
      { id: "industry_position", title: "產業位置與競爭", summary: sections?.competitionAndPosition?.summary,
        competitivePosition: sections?.competitionAndPosition?.summary, publishedIndustryNotes: industryNotes },
      { id: "growth_and_risks", title: "成長與風險",
        investmentThemes: focus.map((theme) => ({
          themeTitle: theme.themeTitle,
          timeHorizon: theme.timeHorizon ?? "尚未提供",
          opportunity: { summary: theme.opportunity?.summary ?? "尚未提供", metrics: theme.opportunity?.metrics ?? [] },
          risk: { summary: theme.risk?.summary ?? "尚未提供", metrics: theme.risk?.metrics ?? [] },
        })) },
      { id: "financial_commentary", title: "財務表現與估值", summary: sections?.financialPerformance?.summary, metrics,
        publishedFinancialHistory: financialHistory(data.finance?.historicalTable),
        items: [
          { id: "v4-forecast", type: "ANALYSIS", label: "預估 EPS", summary: data.finance?.forecast?.statusNote },
          { id: "v4-valuation", type: "ANALYSIS", label: "估值", summary: data.finance?.valuation?.valuationStatus === "UNAVAILABLE" ? data.finance.valuation.statusNote ?? "尚未提供" : data.finance?.valuation?.valuationDisplay ?? data.finance?.valuation?.statusNote },
        ].filter(item => present(item.summary)) },
      { id: "sources_and_limitations", title: "研究來源與資料限制", updatedAt: data.researchAsOf,
        limitations: data.limitationsZhTw ?? [] },
    ],
  };
}

export async function fetchCompanyResearchV4(code: string, signal: AbortSignal): Promise<CompanyResearchV4 | null> {
  const origin = getFormalApiBaseUrl();
  if (!origin) return null;
  const response = await fetch(origin + "/api/v2/stocks/" + encodeURIComponent(code) + "/research-v4", { cache: "no-store", signal });
  if (!response.ok) return null;
  const value: unknown = await response.json();
  if (typeof value !== "object" || !value || !("stockCode" in value) || value.stockCode !== code || !("publicationStatus" in value)) return null;
  return value as CompanyResearchV4;
}
