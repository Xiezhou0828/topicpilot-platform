import type { StockApiItem } from "./stock-api";
import { selectStockQuote } from "./stock-eod-presenter.mjs";
import { getPreviewStockResearch } from "./stock-research-preview";
import { getPreviewStockTopicStories, type TopicStoryView } from "./stock-topic-evidence-preview";

export type StockSidebarFormalTopic = {
  topicId: string;
  topicName: string;
  topicSlug: string | null;
  roleCode: string | null;
  roleLabel: string | null;
  relationshipSummary: string | null;
  evidenceRefs: string[];
  researchVersion: string | null;
  displayOrder: number | null;
};

export type StockSidebarResearchView = {
  stockId: string;
  companyName: string;
  market: string | null;
  quote: {
    price: number | null;
    changePercent: number | null;
    tradingDate: string | null;
    status: string;
  };
  companyIntro: {
    text: string | null;
    sourceType: string | null;
    researchVersion: string | null;
    publicationStatus: string;
  };
  formalTopics: StockSidebarFormalTopic[];
};

const ROLE_LABELS: Record<string, string> = {
  CORE: "核心角色",
  RELATED: "關聯角色",
  REPRESENTATIVE: "代表性角色",
};

function roleLabel(roleCode: string | null): string | null {
  return roleCode ? ROLE_LABELS[roleCode] ?? null : null;
}

function storyIsPublic(story: TopicStoryView | undefined): boolean {
  if (!story || story.formalAssociationReference.approvalState !== "APPROVED") return false;
  return story.researchStatus === "READY" || story.researchStatus === "READY_WITH_LIMITATIONS" || story.researchStatus === "PARTIAL_READY";
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

function storyEvidenceRefs(story: TopicStoryView | undefined): string[] {
  if (!storyIsPublic(story) || !story) return [];
  return unique([
    ...story.sectionEvidenceRefs,
    ...story.nodes.flatMap((node) => node.evidenceRefs),
    ...story.edges.flatMap((edge) => edge.evidenceRefs),
  ]);
}

function topicSort(left: StockSidebarFormalTopic, right: StockSidebarFormalTopic): number {
  if (left.displayOrder !== null && right.displayOrder !== null && left.displayOrder !== right.displayOrder) {
    return left.displayOrder - right.displayOrder;
  }
  if (left.displayOrder !== null) return -1;
  if (right.displayOrder !== null) return 1;
  return (left.topicId ?? "").localeCompare(right.topicId ?? "", "en", { numeric: true });
}

export function projectStockSidebarResearch(stock: Pick<StockApiItem, "code" | "name" | "market" | "summary" | "price" | "changePct" | "eod" | "topicRelations" | "updateMode">): StockSidebarResearchView {
  const quote = selectStockQuote(stock);
  const research = getPreviewStockResearch(stock.code);
  const stories = getPreviewStockTopicStories(stock.code)?.stories ?? [];
  const storiesByName = new Map(stories.map((story, index) => [story.canonicalTopicName, { story, index }]));
  const publishedResearch = research?.publicationStatus === "PUBLISHED" && Boolean(research.summary?.trim());
  const formalSummary = stock.summary?.trim() || null;

  const formalTopics = (stock.topicRelations ?? []).map((relation) => {
    const match = storiesByName.get(relation.topicName);
    const story = match?.story;
    const roleCode = storyIsPublic(story) ? story?.structuralRoleReference.structuralRole ?? null : null;
    return {
      topicId: relation.topicId ?? relation.topicSlug ?? relation.topicName,
      topicName: relation.topicName,
      topicSlug: relation.topicSlug ?? null,
      roleCode,
      roleLabel: roleLabel(roleCode),
      relationshipSummary: storyIsPublic(story) ? story?.storySummary ?? null : null,
      evidenceRefs: storyEvidenceRefs(story),
      researchVersion: research?.researchVersion ?? (story?.researchAsOfDate ?? null),
      displayOrder: match?.index ?? null,
    };
  }).sort(topicSort);

  return {
    stockId: stock.code,
    companyName: stock.name ?? stock.code,
    market: stock.market ?? null,
    quote: {
      price: quote.price,
      changePercent: quote.changePct,
      tradingDate: quote.source === "EOD_SOURCE" ? stock.eod?.tradingDate ?? null : null,
      status: quote.dataStatus,
    },
    companyIntro: {
      text: publishedResearch ? research?.summary ?? null : formalSummary,
      sourceType: publishedResearch ? "PUBLISHED_COMPANY_RESEARCH" : formalSummary ? "FORMAL_STOCK_READ_MODEL" : null,
      researchVersion: publishedResearch ? research?.researchVersion ?? null : null,
      publicationStatus: publishedResearch ? "PUBLISHED" : formalSummary ? "FORMAL_READ_MODEL" : "NOT_AVAILABLE",
    },
    formalTopics,
  };
}
