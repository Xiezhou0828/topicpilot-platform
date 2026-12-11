import { NextResponse } from "next/server";

export type TopicCalendarEntry = {
  rank: number;
  topicSlug: string;
  topicName: string;
  groupName: string;
  averageChange: number;
  positiveCount: number | null;
  eligibleCount: number | null;
  groupPeerCount: number;
  isFirstIn30d: boolean;
  streakDays: number;
  appearances30d: number;
};

export type TopicCalendarDay = {
  date: string;
  weekday: number; // 1 = Mon ... 5 = Fri
  dedupedTop3: TopicCalendarEntry[];
  rawTop3: TopicCalendarEntry[];
};

export type TopicCalendarRecurringItem = {
  topicSlug: string;
  topicName: string;
  groupName: string;
  appearances30d: number;
  latestDate: string;
};

export type TopicCalendarResponse = {
  windowTradingDays: number;
  lookbackTradingDays: number;
  startDate: string | null;
  endDate: string | null;
  generatedAt: string;
  days: TopicCalendarDay[];
  topRecurringDeduped: TopicCalendarRecurringItem[];
  topRecurringRaw: TopicCalendarRecurringItem[];
  firstAppearanceCountDeduped: number;
  firstAppearanceCountRaw: number;
};

type UpstreamTopicItem = {
  slug?: string;
  name?: string;
  groupName?: string | null;
};

type UpstreamSnapshotItem = {
  snapshotDate?: string;
  topicSlug?: string;
  topicName?: string;
  parentTopic?: string | null;
  averageChange?: number | null;
  positiveCount?: number | null;
  eligibleCount?: number | null;
  observedStockCount?: number | null;
  dataStatus?: string | null;
};

type CalendarCacheStore = {
  data: TopicCalendarResponse | null;
  storedAt: number;
  inFlight: Promise<TopicCalendarResponse> | null;
};

const CACHE_FRESH_MS = 10 * 60_000;
const CACHE_STALE_MS = 30 * 60_000;
const UPSTREAM_TIMEOUT_MS = 45_000;
const TARGET_WINDOW_DAYS = 30;
const LOOKBACK_BUFFER_DAYS = 10;
const PAGE_LIMIT = 500;
const MAX_PAGES = 10;

const globalForCalendarCache = globalThis as typeof globalThis & {
  __tpTopicCalendarCache?: CalendarCacheStore;
};

const calendarCache: CalendarCacheStore =
  globalForCalendarCache.__tpTopicCalendarCache ??
  (globalForCalendarCache.__tpTopicCalendarCache = {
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

function isoWeekday(dateStr: string): number {
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return 1;
  const day = parsed.getUTCDay();
  return day === 0 ? 7 : day;
}

function cleanDisplayName(name: string): string {
  return name.replace(/\s*\([A-Za-z0-9\s,&/-]+\)\s*$/, "").trim() || name;
}

function buildTop3ForDay(
  rows: UpstreamSnapshotItem[],
  groupBySlug: Map<string, string>,
  dedupeByGroup: boolean,
): Omit<TopicCalendarEntry, "isFirstIn30d" | "streakDays" | "appearances30d">[] {
  const ranked = rows
    .filter(
      (row): row is UpstreamSnapshotItem & {
        topicSlug: string;
        topicName: string;
        averageChange: number;
      } =>
        typeof row.topicSlug === "string" &&
        row.topicSlug.length > 0 &&
        typeof row.topicName === "string" &&
        row.topicName.length > 0 &&
        typeof row.averageChange === "number" &&
        Number.isFinite(row.averageChange),
    )
    .sort((a, b) => b.averageChange - a.averageChange);

  const top10PositiveGroups = new Map<string, number>();
  for (const row of ranked.slice(0, 12)) {
    if (row.averageChange <= 0) continue;
    const group =
      groupBySlug.get(row.topicSlug) ?? row.parentTopic?.trim() ?? cleanDisplayName(row.topicName);
    top10PositiveGroups.set(group, (top10PositiveGroups.get(group) ?? 0) + 1);
  }

  const chosen: typeof ranked = [];
  const seenGroups = new Set<string>();
  const seenSlugs = new Set<string>();

  for (const row of ranked) {
    if (seenSlugs.has(row.topicSlug)) continue;
    const group =
      groupBySlug.get(row.topicSlug) ?? row.parentTopic?.trim() ?? cleanDisplayName(row.topicName);
    if (dedupeByGroup && seenGroups.has(group)) continue;
    seenSlugs.add(row.topicSlug);
    seenGroups.add(group);
    chosen.push(row);
    if (chosen.length >= 3) break;
  }

  return chosen.map((row, index) => {
    const group =
      groupBySlug.get(row.topicSlug) ?? row.parentTopic?.trim() ?? cleanDisplayName(row.topicName);
    const peerTotal = top10PositiveGroups.get(group) ?? 1;
    const eligible =
      typeof row.eligibleCount === "number" && Number.isFinite(row.eligibleCount)
        ? row.eligibleCount
        : typeof row.observedStockCount === "number" && Number.isFinite(row.observedStockCount)
          ? row.observedStockCount
          : null;
    const positive =
      typeof row.positiveCount === "number" && Number.isFinite(row.positiveCount)
        ? row.positiveCount
        : null;
    return {
      rank: index + 1,
      topicSlug: row.topicSlug,
      topicName: cleanDisplayName(row.topicName),
      groupName: group,
      averageChange: Number(row.averageChange.toFixed(2)),
      positiveCount: positive,
      eligibleCount: eligible,
      groupPeerCount: Math.max(0, peerTotal - 1),
    };
  });
}

function enrichTemporalStats(
  orderedDatesAsc: string[],
  rawByDate: Map<string, Omit<TopicCalendarEntry, "isFirstIn30d" | "streakDays" | "appearances30d">[]>,
  windowStartIndex: number,
): {
  enrichedByDate: Map<string, TopicCalendarEntry[]>;
  topRecurring: TopicCalendarRecurringItem[];
  firstAppearanceCount: number;
} {
  const windowDates = orderedDatesAsc.slice(windowStartIndex);
  const windowDateSet = new Set(windowDates);

  const windowAppearanceCount = new Map<string, number>();
  const latestMetaBySlug = new Map<string, { topicName: string; groupName: string; latestDate: string }>();

  for (const date of windowDates) {
    for (const entry of rawByDate.get(date) ?? []) {
      windowAppearanceCount.set(entry.topicSlug, (windowAppearanceCount.get(entry.topicSlug) ?? 0) + 1);
      latestMetaBySlug.set(entry.topicSlug, {
        topicName: entry.topicName,
        groupName: entry.groupName,
        latestDate: date,
      });
    }
  }

  const enrichedByDate = new Map<string, TopicCalendarEntry[]>();
  const slugHistoryIndices = new Map<string, number[]>();
  let firstAppearanceCount = 0;

  for (let i = 0; i < orderedDatesAsc.length; i += 1) {
    const date = orderedDatesAsc[i];
    const entries = rawByDate.get(date) ?? [];
    const enriched: TopicCalendarEntry[] = entries.map((entry) => {
      const priorIndices = slugHistoryIndices.get(entry.topicSlug) ?? [];
      const lookbackFloor = Math.max(0, i - (TARGET_WINDOW_DAYS - 1));
      const seenInLookback = priorIndices.some((idx) => idx >= lookbackFloor && idx < i);
      const isFirstIn30d = !seenInLookback;

      let streakDays = 1;
      for (let back = i - 1; back >= 0; back -= 1) {
        if (priorIndices.includes(back)) {
          streakDays += 1;
        } else {
          break;
        }
      }

      if (windowDateSet.has(date) && isFirstIn30d) {
        firstAppearanceCount += 1;
      }

      return {
        ...entry,
        isFirstIn30d,
        streakDays,
        appearances30d: windowAppearanceCount.get(entry.topicSlug) ?? 1,
      };
    });

    for (const entry of entries) {
      const list = slugHistoryIndices.get(entry.topicSlug) ?? [];
      list.push(i);
      slugHistoryIndices.set(entry.topicSlug, list);
    }

    if (windowDateSet.has(date)) {
      enrichedByDate.set(date, enriched);
    }
  }

  const topRecurring: TopicCalendarRecurringItem[] = Array.from(windowAppearanceCount.entries())
    .map(([topicSlug, appearances30d]) => {
      const meta = latestMetaBySlug.get(topicSlug);
      return {
        topicSlug,
        topicName: meta?.topicName ?? topicSlug,
        groupName: meta?.groupName ?? "其他題材",
        appearances30d,
        latestDate: meta?.latestDate ?? "",
      };
    })
    .sort((a, b) => b.appearances30d - a.appearances30d || b.latestDate.localeCompare(a.latestDate))
    .slice(0, 6);

  return { enrichedByDate, topRecurring, firstAppearanceCount };
}

async function buildCalendarFromUpstream(origin: string): Promise<TopicCalendarResponse> {
  const targetDatesNeeded = TARGET_WINDOW_DAYS + LOOKBACK_BUFFER_DAYS;

  const [topicsPayload, firstPage] = await Promise.all([
    fetchJson<{ items?: UpstreamTopicItem[] }>(`${origin}/api/v2/topics?limit=200`),
    fetchJson<{ items?: UpstreamSnapshotItem[]; total?: number }>(
      `${origin}/api/v2/topic-snapshots?latest=false&limit=${PAGE_LIMIT}&offset=0`,
    ),
  ]);

  const groupBySlug = new Map<string, string>();
  for (const item of topicsPayload.items ?? []) {
    if (typeof item.slug === "string" && item.slug.length > 0 && typeof item.groupName === "string" && item.groupName.trim()) {
      groupBySlug.set(item.slug, item.groupName.trim());
    }
  }

  const allSnapshots: UpstreamSnapshotItem[] = [...(firstPage.items ?? [])];
  const totalAvailable = typeof firstPage.total === "number" ? firstPage.total : allSnapshots.length;
  const distinctDates = new Set<string>(
    allSnapshots
      .map((row) => row.snapshotDate)
      .filter((date): date is string => typeof date === "string" && date.length > 0),
  );

  // Fetch additional pages in controlled batches of 3 until we cover 30 days + lookback buffer.
  let nextOffset = PAGE_LIMIT;
  let pageCount = 1;
  while (
    distinctDates.size < targetDatesNeeded &&
    nextOffset < totalAvailable &&
    pageCount < MAX_PAGES
  ) {
    const batchOffsets: number[] = [];
    for (let i = 0; i < 3 && nextOffset < totalAvailable && pageCount < MAX_PAGES; i += 1) {
      batchOffsets.push(nextOffset);
      nextOffset += PAGE_LIMIT;
      pageCount += 1;
    }
    const batchResults = await Promise.all(
      batchOffsets.map((offset) =>
        fetchJson<{ items?: UpstreamSnapshotItem[] }>(
          `${origin}/api/v2/topic-snapshots?latest=false&limit=${PAGE_LIMIT}&offset=${offset}`,
        ),
      ),
    );
    for (const page of batchResults) {
      for (const row of page.items ?? []) {
        allSnapshots.push(row);
        if (typeof row.snapshotDate === "string" && row.snapshotDate.length > 0) {
          distinctDates.add(row.snapshotDate);
        }
      }
    }
  }

  const rowsByDate = new Map<string, UpstreamSnapshotItem[]>();
  for (const row of allSnapshots) {
    if (typeof row.snapshotDate !== "string" || !row.snapshotDate) continue;
    const bucket = rowsByDate.get(row.snapshotDate) ?? [];
    bucket.push(row);
    rowsByDate.set(row.snapshotDate, bucket);
  }

  const allDatesAsc = Array.from(rowsByDate.keys()).sort();
  // Drop the oldest partial date if pagination cut mid-day (keep only dates with >= 50% of max topic count).
  const maxDayRows = Math.max(...Array.from(rowsByDate.values()).map((list) => list.length), 1);
  const completeDatesAsc = allDatesAsc.filter(
    (date) => (rowsByDate.get(date)?.length ?? 0) >= Math.max(10, Math.floor(maxDayRows * 0.5)),
  );

  const boundedAsc = completeDatesAsc.slice(-targetDatesNeeded);
  const windowStartIndex = Math.max(0, boundedAsc.length - TARGET_WINDOW_DAYS);

  const dedupedRawByDate = new Map<
    string,
    Omit<TopicCalendarEntry, "isFirstIn30d" | "streakDays" | "appearances30d">[]
  >();
  const rawTop3ByDate = new Map<
    string,
    Omit<TopicCalendarEntry, "isFirstIn30d" | "streakDays" | "appearances30d">[]
  >();

  for (const date of boundedAsc) {
    const dayRows = rowsByDate.get(date) ?? [];
    dedupedRawByDate.set(date, buildTop3ForDay(dayRows, groupBySlug, true));
    rawTop3ByDate.set(date, buildTop3ForDay(dayRows, groupBySlug, false));
  }

  const dedupedEnriched = enrichTemporalStats(boundedAsc, dedupedRawByDate, windowStartIndex);
  const rawEnriched = enrichTemporalStats(boundedAsc, rawTop3ByDate, windowStartIndex);

  const windowDatesDesc = boundedAsc.slice(windowStartIndex).reverse();
  const days: TopicCalendarDay[] = windowDatesDesc.map((date) => ({
    date,
    weekday: isoWeekday(date),
    dedupedTop3: dedupedEnriched.enrichedByDate.get(date) ?? [],
    rawTop3: rawEnriched.enrichedByDate.get(date) ?? [],
  }));

  return {
    windowTradingDays: days.length,
    lookbackTradingDays: boundedAsc.length,
    startDate: days.length > 0 ? days[days.length - 1].date : null,
    endDate: days.length > 0 ? days[0].date : null,
    generatedAt: new Date().toISOString(),
    days,
    topRecurringDeduped: dedupedEnriched.topRecurring,
    topRecurringRaw: rawEnriched.topRecurring,
    firstAppearanceCountDeduped: dedupedEnriched.firstAppearanceCount,
    firstAppearanceCountRaw: rawEnriched.firstAppearanceCount,
  };
}

function loadCalendarCoalesced(origin: string): Promise<TopicCalendarResponse> {
  if (calendarCache.inFlight) {
    return calendarCache.inFlight;
  }
  const promise = buildCalendarFromUpstream(origin)
    .then((data) => {
      calendarCache.data = data;
      calendarCache.storedAt = Date.now();
      return data;
    })
    .finally(() => {
      calendarCache.inFlight = null;
    });
  calendarCache.inFlight = promise;
  return promise;
}

export async function GET(): Promise<NextResponse> {
  const origin = resolveUpstreamOrigin();
  if (!origin) {
    return NextResponse.json(
      { detail: "Upstream API origin is not configured." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const now = Date.now();
  if (calendarCache.data) {
    const ageMs = now - calendarCache.storedAt;
    if (ageMs <= CACHE_FRESH_MS) {
      return NextResponse.json(calendarCache.data, {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
          "X-Calendar-Cache": "HIT",
        },
      });
    }
    if (ageMs <= CACHE_STALE_MS) {
      void loadCalendarCoalesced(origin).catch(() => {});
      return NextResponse.json(calendarCache.data, {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=60, stale-while-revalidate=600",
          "X-Calendar-Cache": "STALE",
        },
      });
    }
  }

  try {
    const data = await loadCalendarCoalesced(origin);
    return NextResponse.json(data, {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=120, stale-while-revalidate=600",
        "X-Calendar-Cache": "MISS",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load topic calendar.";
    return NextResponse.json(
      { detail: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
