import { NextResponse } from "next/server";
import type { TopicSummary } from "../../lib/topic-api";

type UpstreamCatalogNode = {
  topicId: string;
  slug: string;
  name: string;
  kind: "PARENT" | "LEAF";
  enabled: boolean;
  hierarchy?: {
    kind?: "PARENT" | "LEAF";
    parents?: Array<{ topicId: string; slug: string; name: string; kind: "PARENT" | "LEAF"; relationType?: string | null }>;
    children?: Array<{ topicId: string; slug: string; name: string; kind: "PARENT" | "LEAF"; relationType?: string | null }>;
  };
  currentFormalSnapshot?: {
    availability?: { state?: string; reason?: string | null };
    snapshot?: {
      snapshotDate?: string | null;
      topicScore?: number | null;
      marketGrade?: string | null;
      topicDirection?: string | null;
      coveragePct?: number | null;
      stockCount?: number | null;
    } | null;
  };
  members?: Array<unknown> | null;
};

type UpstreamTopicState = {
  topicId?: string;
  slug: string;
  dataDate?: string | null;
  score?: number | null;
  grade?: string | null;
  direction?: string | null;
  strengthState?: string | null;
  readableState?: string | null;
  coveragePct?: number | null;
  constituentCount?: number | null;
  lifecycle?: {
    currentStage?: string | null;
    currentStageEnteredAt?: string | null;
    currentStageTradingDays?: number | null;
    candidateStage?: string | null;
    dataStatus?: string | null;
  } | null;
  ownerSeededV0?: {
    status?: string | null;
    diagnosticOnly?: boolean | null;
    asOfDate?: string | null;
    absolute?: { score?: number | null; grade?: string | null } | null;
    relative?: { score?: number | null; grade?: string | null } | null;
  } | null;
};

type OverviewPayload = {
  items: TopicSummary[];
  generatedAt: string;
};

type OverviewCacheStore = {
  data: OverviewPayload | null;
  storedAt: number;
  inFlight: Promise<OverviewPayload> | null;
};

const CACHE_FRESH_MS = 5 * 60_000;
const CACHE_STALE_MS = 30 * 60_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

const globalForOverviewCache = globalThis as typeof globalThis & {
  __tpTopicOverviewCache?: OverviewCacheStore;
};

const overviewCache: OverviewCacheStore =
  globalForOverviewCache.__tpTopicOverviewCache ??
  (globalForOverviewCache.__tpTopicOverviewCache = {
    data: null,
    storedAt: 0,
    inFlight: null,
  });

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) {
    return true;
  }
  return false;
}

function resolveUpstreamOrigin(): string | null {
  const raw =
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ||
    process.env.PUBLIC_API_BASE_URL?.trim() ||
    "";
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname !== "/" && parsed.pathname !== "") return null;
  if (isPrivateOrLocalHostname(parsed.hostname)) return null;
  return parsed.origin;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Upstream ${response.status} for ${url}`);
  }
  return response.json() as Promise<T>;
}

async function fetchSlimTopicOverview(origin: string): Promise<OverviewPayload> {
  const [catalogPage, statePage] = await Promise.all([
    fetchJson<{ items?: UpstreamCatalogNode[] }>(`${origin}/api/v2/topic-catalog?limit=500&offset=0`),
    fetchJson<{ items?: UpstreamTopicState[] }>(`${origin}/api/v2/topics?limit=500&offset=0`).catch(
      () => ({ items: [] as UpstreamTopicState[] }),
    ),
  ]);

  const catalogItems = Array.isArray(catalogPage.items) ? catalogPage.items : [];
  const stateBySlug = new Map<string, UpstreamTopicState>();
  for (const s of Array.isArray(statePage.items) ? statePage.items : []) {
    if (s && typeof s.slug === "string") stateBySlug.set(s.slug, s);
  }

  const items: TopicSummary[] = catalogItems.map((cat) => {
    const st = stateBySlug.get(cat.slug) ?? null;
    const parents = (cat.hierarchy?.parents ?? []).map((p) => ({
      topicId: p.topicId,
      slug: p.slug,
      name: p.name,
      kind: p.kind,
      relationType: p.relationType ?? null,
    }));
    const children = (cat.hierarchy?.children ?? []).map((c) => ({
      topicId: c.topicId,
      slug: c.slug,
      name: c.name,
      kind: c.kind,
      relationType: c.relationType ?? null,
    }));
    const snap = cat.currentFormalSnapshot?.snapshot ?? null;
    const availabilityState =
      (cat.currentFormalSnapshot?.availability?.state as TopicSummary["snapshotAvailability"]) ??
      "UNAVAILABLE";
    const availabilityReason = cat.currentFormalSnapshot?.availability?.reason ?? null;

    const v0 = st?.ownerSeededV0;
    const formalStrength =
      v0 && v0.status === "AVAILABLE" && v0.diagnosticOnly === false
        ? {
            absolute: {
              score: numOrNull(v0.absolute?.score),
              grade: textOrNull(v0.absolute?.grade),
            },
            relative: {
              score: numOrNull(v0.relative?.score),
              grade: textOrNull(v0.relative?.grade),
            },
            asOfDate: v0.asOfDate ?? null,
            publicationStatus: "FORMAL" as const,
          }
        : null;

    const lifecycle =
      cat.kind === "LEAF" && st?.lifecycle
        ? {
            currentStage: st.lifecycle.currentStage ?? null,
            currentStageEnteredAt: st.lifecycle.currentStageEnteredAt ?? null,
            currentStageTradingDays: numOrNull(st.lifecycle.currentStageTradingDays),
            candidateStage: st.lifecycle.candidateStage ?? null,
            history: [],
            dataStatus:
              (st.lifecycle.dataStatus as NonNullable<TopicSummary["lifecycle"]>["dataStatus"]) ??
              "NOT_AVAILABLE",
          }
        : undefined;

    return {
      topicId: cat.topicId,
      slug: cat.slug,
      name: cat.name,
      kind: cat.kind,
      hierarchy: {
        kind: cat.kind,
        parents,
        children,
      },
      catalog: null,
      leafState: null,
      snapshotAvailability: availabilityState,
      snapshotAvailabilityReason: availabilityReason,
      groupName: parents[0]?.name ?? null,
      topicType: cat.kind,
      enabled: Boolean(cat.enabled),
      dataDate: st?.dataDate ?? snap?.snapshotDate ?? null,
      score: numOrNull(st?.score) ?? numOrNull(snap?.topicScore),
      grade: st?.grade ?? snap?.marketGrade ?? null,
      strengthState: cat.kind === "LEAF" ? st?.strengthState ?? null : null,
      readableState:
        cat.kind === "LEAF" ? st?.readableState ?? "尚未提供" : "Parent Topic",
      coveragePct: numOrNull(st?.coveragePct) ?? numOrNull(snap?.coveragePct),
      constituentCount:
        cat.kind === "LEAF"
          ? numOrNull(st?.constituentCount) ??
            numOrNull(snap?.stockCount) ??
            (Array.isArray(cat.members) ? cat.members.length : null)
          : null,
      direction:
        cat.kind === "LEAF" ? st?.direction ?? snap?.topicDirection ?? null : null,
      status: [],
      lifecycle,
      formalStrength,
    };
  });

  return {
    items,
    generatedAt: new Date().toISOString(),
  };
}

function refreshCache(origin: string): Promise<OverviewPayload> {
  if (!overviewCache.inFlight) {
    overviewCache.inFlight = fetchSlimTopicOverview(origin)
      .then((fresh) => {
        overviewCache.data = fresh;
        overviewCache.storedAt = Date.now();
        return fresh;
      })
      .finally(() => {
        overviewCache.inFlight = null;
      });
  }
  return overviewCache.inFlight;
}

export async function GET(request: Request): Promise<Response> {
  const origin = resolveUpstreamOrigin();
  if (!origin) {
    return NextResponse.json(
      { error: "Upstream API origin is not configured." },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const forceRefresh = searchParams.get("refresh") === "1";

  const now = Date.now();
  const age = overviewCache.data ? now - overviewCache.storedAt : Number.POSITIVE_INFINITY;

  if (!forceRefresh && overviewCache.data && age < CACHE_FRESH_MS) {
    return NextResponse.json(overviewCache.data, {
      headers: { "Cache-Control": "public, max-age=120", "X-Topic-Overview-Cache": "HIT" },
    });
  }

  if (!forceRefresh && overviewCache.data && age < CACHE_STALE_MS) {
    void refreshCache(origin).catch(() => {});
    return NextResponse.json(overviewCache.data, {
      headers: { "Cache-Control": "public, max-age=60", "X-Topic-Overview-Cache": "STALE" },
    });
  }

  try {
    const fresh = await refreshCache(origin);
    return NextResponse.json(fresh, {
      headers: { "Cache-Control": "public, max-age=120", "X-Topic-Overview-Cache": "MISS" },
    });
  } catch (error) {
    if (overviewCache.data) {
      return NextResponse.json(overviewCache.data, {
        headers: { "X-Topic-Overview-Cache": "FALLBACK" },
      });
    }
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load topic overview.",
      },
      { status: 502 },
    );
  }
}
