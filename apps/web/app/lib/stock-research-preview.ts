/* eslint-disable @typescript-eslint/no-explicit-any -- Research packages are versioned JSON boundaries; runtime guards normalize them below. */
import research1303 from "../data/research-v2/1303.json";
import research1314 from "../data/research-v2/1314.json";
import research1319 from "../data/research-v2/1319.json";

export type ResearchStatus = string;

export type ResearchSource = {
  id: string;
  title?: string | null;
  documentTitle?: string | null;
  type?: string | null;
  publisher?: string | null;
  publishedAt?: string | null;
  documentDate?: string | null;
  retrievedAt?: string | null;
  url?: string | null;
  status?: string | null;
  claim?: string | null;
  tier?: string | null;
};

export type RevenueItem = {
  id: string;
  name: string;
  value: number;
  share?: number | null;
  businessGroupId?: string | null;
  sourceEvidenceIds?: string[];
};

export type RevenueDataset = {
  id: string;
  name?: string | null;
  period?: string | null;
  periodType?: string | null;
  reportingBasis?: string | null;
  currency?: string | null;
  unit?: string | null;
  total?: number | null;
  items: RevenueItem[];
  sourceEvidenceIds?: string[];
  reconciliation?: string | null;
  chartEligible?: boolean;
  notes?: string | null;
  status?: ResearchStatus;
};

export type BusinessGroup = {
  id: string;
  name: string;
  summary?: string | null;
  products?: string[];
  applications?: string[];
  coreProduct?: string | null;
  marketPosition?: string | null;
  contributionTimeline?: string | null;
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type ProductLifecycleStage =
  | "CONCEPT"
  | "ROADMAP"
  | "SAMPLE_SENT"
  | "CUSTOMER_EVALUATION"
  | "QUALIFICATION_IN_PROGRESS"
  | "CERTIFIED"
  | "PILOT_PRODUCTION"
  | "MASS_PRODUCTION"
  | "COMMERCIAL_REVENUE";

export type ProductLifecycle = {
  stage: ProductLifecycleStage;
  asOfDate?: string | null;
  expectedContributionPeriod?: string | null;
  confidence: "DIRECT" | "CORROBORATED";
  sourceEvidenceIds: string[];
  statusNote?: string | null;
};

export const PRODUCT_LIFECYCLE_LABELS: Record<ProductLifecycleStage, string> = {
  CONCEPT: "概念",
  ROADMAP: "產品規劃",
  SAMPLE_SENT: "已送樣",
  CUSTOMER_EVALUATION: "客戶評估",
  QUALIFICATION_IN_PROGRESS: "認證／驗證中",
  CERTIFIED: "認證通過",
  PILOT_PRODUCTION: "試量產",
  MASS_PRODUCTION: "量產",
  COMMERCIAL_REVENUE: "商業收入",
};

const PRODUCT_LIFECYCLE_STAGES = new Set<ProductLifecycleStage>([
  "CONCEPT",
  "ROADMAP",
  "SAMPLE_SENT",
  "CUSTOMER_EVALUATION",
  "QUALIFICATION_IN_PROGRESS",
  "CERTIFIED",
  "PILOT_PRODUCTION",
  "MASS_PRODUCTION",
  "COMMERCIAL_REVENUE",
]);

/** Only source-backed lifecycle records can reach the UI. Inference without lineage fails closed. */
export function normalizeProductLifecycle(value: unknown): ProductLifecycle | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  const stage = candidate.stage;
  const confidence = candidate.confidence;
  const sourceEvidenceIds = Array.isArray(candidate.sourceEvidenceIds)
    ? candidate.sourceEvidenceIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  if (typeof stage !== "string" || !PRODUCT_LIFECYCLE_STAGES.has(stage as ProductLifecycleStage)) return null;
  if (confidence !== "DIRECT" && confidence !== "CORROBORATED") return null;
  if (!sourceEvidenceIds.length) return null;
  return {
    stage: stage as ProductLifecycleStage,
    asOfDate: typeof candidate.asOfDate === "string" ? candidate.asOfDate : null,
    expectedContributionPeriod: typeof candidate.expectedContributionPeriod === "string" ? candidate.expectedContributionPeriod : null,
    confidence,
    sourceEvidenceIds,
    statusNote: typeof candidate.statusNote === "string" ? candidate.statusNote : null,
  };
}

export type ResearchProduct = {
  id: string;
  name: string;
  businessGroupId?: string | null;
  applications?: string[];
  specification?: string | null;
  generation?: string | null;
  qualificationStatus?: string | null;
  contributionTimeline?: string | null;
  lifecycle?: ProductLifecycle | null;
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type Investment = {
  id: string;
  name: string;
  stockCode?: string | null;
  businessGroupId?: string | null;
  business?: string | null;
  relationshipType?: string | null;
  holdingPercent?: number | null;
  materiality?: string | null;
  materialityReason?: string | null;
  businessDescription?: string | null;
  financialImpact?: string | null;
  strategicImpact?: string | null;
  accountingTreatment?: string | null;
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type ChainNode = {
  value?: string | null;
  subtitle?: string | null;
  marketShare?: string | null;
  relatedThemes?: Array<string | { name?: string | null; slug?: string | null; topicSlug?: string | null }> | null;
};

export type ChainNodeInput = string | ChainNode | null;

export type Chain = {
  id: string;
  name: string;
  businessGroupId?: string | null;
  companyPosition?: "UPSTREAM" | "MIDSTREAM" | "DOWNSTREAM" | "INTEGRATED" | "MIXED" | null;
  upstream?: ChainNodeInput;
  companyRole?: ChainNodeInput;
  downstream?: ChainNodeInput;
  competitiveAdvantages?: string[];
  competitiveConstraints?: string[];
  capexEfficiency?: string | null;
  capacityLaunchTiming?: string | null;
  entryBarriers?: string[];
  pricingPower?: string | null;
  spreadRisk?: string | null;
  competitors?: string[];
  evidenceIds?: string[];
  status?: ResearchStatus;
};

export type ResolvedCompetitor = {
  name: string;
  stockId: string | null;
  market: "TPE" | "TWO" | null;
};

// Deterministic aliases resolved from the checked-in Taiwan instrument reference
// bundle. A missing alias stays non-navigable instead of becoming a guessed link.
const COMPETITOR_STOCK_MASTER: Record<string, { stockId: string; market: "TPE" | "TWO" }> = {
  "台玻": { stockId: "1802", market: "TPE" },
  "富喬": { stockId: "1815", market: "TWO" },
  "聯茂": { stockId: "6213", market: "TPE" },
  "台燿": { stockId: "6274", market: "TWO" },
  "台化": { stockId: "1326", market: "TPE" },
  "台塑化": { stockId: "6505", market: "TPE" },
};

export function resolveCompetitor(name: string): ResolvedCompetitor {
  const normalized = name.trim();
  const match = COMPETITOR_STOCK_MASTER[normalized];
  return { name: normalized, stockId: match?.stockId ?? null, market: match?.market ?? null };
}

export type GrowthFactor = {
  id: string;
  name: string;
  summary?: string | null;
  mechanism?: string | null;
  affectedBusinesses?: string[];
  observationIndicators?: string[];
  indicators?: string[];
  timeHorizon?: string | null;
  horizon?: string | null;
  relatedRiskIds?: string[];
  supportingEvidenceIds?: string[];
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type RiskFactor = {
  id: string;
  name: string;
  summary?: string | null;
  mechanism?: string | null;
  affectedBusinesses?: string[];
  observationIndicators?: string[];
  indicators?: string[];
  timeHorizon?: string | null;
  horizon?: string | null;
  relatedGrowthIds?: string[];
  supportingEvidenceIds?: string[];
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type InvestmentTheme = {
  themeTitle: string;
  timeHorizon: string;
  impactLevel?: "HIGH" | "MEDIUM" | "LOW" | null;
  probability?: "HIGH" | "MEDIUM_HIGH" | "MEDIUM" | "LOW" | null;
  pricingPower?: {
    assessment?: string | null;
    costPassThrough?: string | null;
    spreadRisk?: string | null;
  } | null;
  opportunity: {
    summary: string;
    metrics: string[];
  };
  risk: {
    summary: string;
    metrics: string[];
  };
};

export type OperatingMatrixValue = {
  value: number | null;
  unit?: string | null;
  share?: number | null;
  period?: string | null;
  statusNote?: string | null;
};

export type OperatingMatrixRow = {
  id: string;
  name: string;
  revenue: OperatingMatrixValue | null;
  profit: OperatingMatrixValue | null;
  products: string[];
  productDetails: ResearchProduct[];
  applications: string[];
  investmentLinks: Investment[];
  sourceEvidenceIds: string[];
  status?: ResearchStatus;
};

export type FinancialForecast = {
  value: number | null;
  unit?: string | null;
  currency?: string | null;
  period?: string | null;
  periodType?: string | null;
  changePercent?: number | null;
  status?: ResearchStatus;
};

export type FinancialMetric = {
  id: string;
  label: string;
  value: number;
  unit?: string | null;
  currency?: string | null;
  period?: string | null;
  periodType?: string | null;
  periodLabelType?: string | null;
  reportingBasis?: string | null;
  metricDefinition?: string | null;
  comparisonPeriod?: string | null;
  sourceEvidenceIds?: string[];
  forecast?: FinancialForecast | null;
  type?: string | null;
  status?: ResearchStatus;
};

export type FinancialItem = {
  id: string;
  type?: string | null;
  label: string;
  summary?: string | null;
  period?: string | null;
  reportingBasis?: string | null;
  unit?: string | null;
};

export type FullResearch = {
  summary?: string | null;
  facts?: string[];
  inference?: string | null;
  v2?: Record<string, any> | null;
  revenueStructure?: {
    known?: string | null;
    segmentProfit?: string | null;
    geography?: string | null;
    investmentProfitDrivers?: string | null;
    investmentCoverage?: string | null;
    notEstablished?: string[];
    reason?: string | null;
    v2?: {
      summary?: { summary?: string | null; status?: ResearchStatus; evidenceIds?: string[] } | string | null;
      revenueDatasets?: RevenueDataset[];
      profitDatasets?: RevenueDataset[];
      financialMetrics?: FinancialMetric[];
      investmentItems?: Investment[];
      investmentStatus?: ResearchStatus;
      investmentReason?: string | null;
      managementTopics?: ManagementTopic[];
    } | null;
  } | null;
  researchHistory?: {
    version?: string | null;
    asOf?: string | null;
    method?: string | null;
    publication?: string | null;
    nextReview?: string | null;
  } | null;
};

export type ManagementTopic = {
  id: string;
  topic: string;
  summary?: string | null;
  statementDate?: string | null;
  sourceEvidenceIds?: string[];
  status?: ResearchStatus;
};

export type ResearchGap = {
  fieldPath?: string | null;
  status?: ResearchStatus;
  reason?: string | null;
};

export type ResearchOverviewDetail = {
  label: string;
  content: string;
};

export type ResearchOverviewKey = "businessModel" | "coreBusiness" | "mainProducts" | "industryRole";

export type CompanyResearchGroup = {
  id: string;
  title: string;
  summary?: string | null;
  positioning?: string | null;
  facts?: string[];
  operatingModel?: string | null;
  coreBusiness?: string | null;
  products?: ResearchProduct[] | string | null;
  industryRole?: string | null;
  overviewData?: Partial<Record<ResearchOverviewKey, { shortDesc?: string | null }>> | null;
  overviewDetails?: Partial<Record<ResearchOverviewKey, ResearchOverviewDetail[]>>;
  coreObservation?: string | null;
  businessGroups?: BusinessGroup[];
  operatingMatrix?: OperatingMatrixRow[];
  revenue?: {
    datasets?: RevenueDataset[];
    metrics?: FinancialMetric[];
    narrative?: string | null;
    basis?: string | null;
    status?: ResearchStatus;
  } | null;
  profit?: {
    datasets?: RevenueDataset[];
    metrics?: FinancialMetric[];
    narrative?: string | null;
    basis?: string | null;
    status?: ResearchStatus;
  } | null;
  investments?: {
    items?: Investment[];
    limitations?: string[];
    status?: ResearchStatus;
    reason?: string | null;
  } | null;
  chains?: Chain[];
  customers?: string[];
  competitors?: string[];
  competitivePosition?: string | null;
  publishedIndustryNotes?: { label: string; summary: string }[];
  publishedFinancialHistory?: {
    unitNote?: string | null;
    columns: { key: string; label: string }[];
    rows: { id: string; label: string; unit?: string | null; values: Record<string, number | null>; statusNote?: string | null }[];
  };
  limitations?: string[];
  growthFactors?: GrowthFactor[];
  riskFactors?: RiskFactor[];
  investmentThemes?: InvestmentTheme[];
  metrics?: FinancialMetric[];
  items?: FinancialItem[];
  managementTopics?: ManagementTopic[];
  updatedAt?: string | null;
  periods?: string[];
  sources?: ResearchSource[];
  gaps?: ResearchGap[];
  conflicts?: string[];
  uncertainties?: string[];
  sourceSection?: string[];
  evidenceIds?: string[];
  fullResearch?: FullResearch | null;
};

export type CompanyResearchViewV2 = {
  schemaVersion: "company-research-view.v2";
  inputSchemaVersion?: string;
  researchId: string;
  stock: { code: string; nameZh: string; market?: string | null };
  researchVersion?: string | null;
  researchAsOf?: string | null;
  coverageStatus?: ResearchStatus;
  publicationStatus?: string | null;
  summary?: string | null;
  groups: CompanyResearchGroup[];
};

function normalizedText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function normalizedArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizedText).filter(Boolean);
}

function metricValue(item: any, fallbackUnit?: string | null): OperatingMatrixValue {
  const rawValue = typeof item?.value === "number" && Number.isFinite(item.value) ? item.value : null;
  return {
    value: rawValue,
    unit: item?.unit ?? fallbackUnit ?? null,
    share: typeof item?.share === "number" && Number.isFinite(item.share) ? item.share : null,
    period: item?.period ?? null,
    statusNote: item?.missingNote ?? item?.statusNote ?? null,
  };
}

function sameBusinessGroup(item: any, businessGroup: BusinessGroup): boolean {
  return Boolean(item?.businessGroupId && item.businessGroupId === businessGroup.id);
}

function investmentText(investment: Investment): string {
  return normalizedText([
    investment.business,
    investment.businessDescription,
    investment.strategicImpact,
  ].filter(Boolean).join(" "));
}

/**
 * Build the single operating/revenue/profit/investment projection used by the
 * company page. It only joins records when the package supplies the same
 * businessGroupId or an explicit business description match; it never assigns
 * an investment to a segment by financial intuition alone.
 */
export function getOperatingMatrix(group: CompanyResearchGroup | null | undefined): OperatingMatrixRow[] {
  if (!group) return [];
  if (group.operatingMatrix?.length) return group.operatingMatrix;

  const revenueDataset = [...(group.revenue?.datasets ?? [])].find((dataset) => dataset.chartEligible) ?? group.revenue?.datasets?.[0] ?? null;
  const profitDataset = group.profit?.datasets?.[0] ?? null;
  const revenueItems = revenueDataset?.items ?? [];
  const profitItems = profitDataset?.items ?? [];
  const products = Array.isArray(group.products) ? group.products : [];
  const investments = group.investments?.items ?? [];
  const groups = [...(group.businessGroups ?? [])];

  for (const item of [...revenueItems, ...profitItems]) {
    if (item.businessGroupId && !groups.some((candidate) => candidate.id === item.businessGroupId)) {
      groups.push({ id: item.businessGroupId, name: item.name, status: "PARTIAL" });
    }
  }

  const rows = groups.map((businessGroup) => {
    const revenueItem = revenueItems.find((item) => sameBusinessGroup(item, businessGroup)) ?? null;
    const profitItem = profitItems.find((item) => sameBusinessGroup(item, businessGroup)) ?? null;
    const groupProducts = products.filter((product) => product.businessGroupId === businessGroup.id);
    const explicitInvestments = investments.filter((investment) => investment.businessGroupId === businessGroup.id);
    const describedInvestments = investments.filter((investment) => {
      if (investment.businessGroupId || explicitInvestments.includes(investment)) return false;
      const text = investmentText(investment);
      return Boolean(text && (text.includes(businessGroup.name) || text.includes(businessGroup.id)));
    });
    return {
      id: businessGroup.id,
      name: businessGroup.name,
      revenue: revenueItem ? metricValue(revenueItem, revenueDataset?.unit) : null,
      profit: profitItem ? metricValue(profitItem, profitDataset?.unit) : null,
      products: [...new Set(groupProducts.length ? groupProducts.map((product) => product.name) : normalizedArray(businessGroup.products))],
      productDetails: groupProducts,
      applications: [...new Set([...groupProducts.flatMap((product) => product.applications ?? []), ...normalizedArray(businessGroup.applications)])],
      investmentLinks: [...explicitInvestments, ...describedInvestments],
      sourceEvidenceIds: [...new Set([
        ...(businessGroup.sourceEvidenceIds ?? []),
        ...(revenueItem?.sourceEvidenceIds ?? []),
        ...(profitItem?.sourceEvidenceIds ?? []),
      ])],
      status: businessGroup.status ?? (revenueItem || profitItem ? "PARTIAL" : "MISSING"),
    };
  });

  const assignedProfitIds = new Set(rows.flatMap((row) => profitItems.filter((item) => row.profit?.value === item.value && item.businessGroupId === row.id).map((item) => item.id)));
  const unassignedProfitItems = profitItems.filter((item) => !item.businessGroupId || !groups.some((candidate) => candidate.id === item.businessGroupId));
  const unassignedInvestments = investments.filter((investment) => !investment.businessGroupId && !rows.some((row) => row.investmentLinks.some((item) => item.id === investment.id)));
  const otherProfit = unassignedProfitItems.find((item) => /其他/u.test(item.name));
  if (otherProfit || unassignedInvestments.length) {
    rows.push({
      id: "other-investment-profit",
      name: "其他／轉投資收益",
      revenue: null,
      profit: otherProfit ? metricValue(otherProfit, profitDataset?.unit) : null,
      products: [],
      productDetails: [],
      applications: [],
      investmentLinks: unassignedInvestments,
      sourceEvidenceIds: [...new Set([
        ...(otherProfit?.sourceEvidenceIds ?? []),
        ...unassignedInvestments.flatMap((investment) => investment.sourceEvidenceIds ?? []),
      ])],
      status: "PARTIAL",
    });
  }
  for (const item of unassignedProfitItems) {
    if (item === otherProfit || assignedProfitIds.has(item.id)) continue;
    rows.push({
      id: item.id,
      name: item.name,
      revenue: null,
      profit: metricValue(item, profitDataset?.unit),
      products: [],
      productDetails: [],
      applications: [],
      investmentLinks: [],
      sourceEvidenceIds: item.sourceEvidenceIds ?? [],
      status: "PARTIAL",
    });
  }
  return rows;
}

const FIXTURES: Record<string, CompanyResearchViewV2> = {
  // 1303 is a public render projection, not the original research package.
  "1303": research1303 as CompanyResearchViewV2,
  "1314": research1314 as CompanyResearchViewV2,
  "1319": research1319 as CompanyResearchViewV2,
};

export function getPreviewStockResearch(code: string): CompanyResearchViewV2 | null {
  return FIXTURES[code.trim()] ?? null;
}

export function getResearchGroup(view: CompanyResearchViewV2 | null, id: string): CompanyResearchGroup | null {
  return view?.groups.find((group) => group.id === id) ?? null;
}

export function getOfficialSources(view: CompanyResearchViewV2 | null): ResearchSource[] {
  const group = getResearchGroup(view, "sources_and_limitations");
  const sources = group?.sources ?? [];
  const seen = new Set<string>();
  return sources.filter((source) => {
    const isOfficial = source.tier === "P2" || source.type?.startsWith("OFFICIAL_");
    const isInternal = /FIXTURE|INTERNAL|TEST|MAPPING/i.test(source.type ?? "") || /fixture|test/i.test(`${source.title ?? ""} ${source.documentTitle ?? ""}`);
    if (!isOfficial || isInternal || !source.url || seen.has(source.url)) return false;
    seen.add(source.url);
    return true;
  });
}
