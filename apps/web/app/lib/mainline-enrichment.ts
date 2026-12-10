"use client";

import { useEffect, useMemo, useState } from "react";

export type MainlineLeaderStock = {
  code: string;
  name: string;
  changePct: number;
};

export type MainlineTopicEnrichment = {
  groupName: string | null;
  positiveCount: number;
  observedCount: number;
  leaders: MainlineLeaderStock[];
};

type TopicDetailPayload = {
  groupName?: string | null;
  constituents?: Array<{
    code?: string;
    symbol?: string;
    name?: string;
    changePct?: number | null;
    observedClassification?: string | null;
  }>;
};

const enrichmentCache = new Map<string, MainlineTopicEnrichment>();

export function useMainlineEnrichment(slugs: readonly string[]): Record<string, MainlineTopicEnrichment> {
  const key = slugs.join("|");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!key) return;
    const targets = key.split("|").filter(Boolean);
    const missing = targets.filter((slug) => !enrichmentCache.has(slug));
    if (missing.length === 0) return;

    let cancelled = false;
    void Promise.all(
      missing.map(async (slug) => {
        try {
          const response = await fetch(`/api/proxy/api/v2/topics/${encodeURIComponent(slug)}`, {
            headers: { Accept: "application/json" },
          });
          if (!response.ok) return false;
          const payload = (await response.json()) as TopicDetailPayload;
          const valid = (payload.constituents ?? []).filter(
            (item): item is { code?: string; symbol?: string; name: string; changePct: number } =>
              typeof item.name === "string" &&
              item.name.length > 0 &&
              typeof item.changePct === "number" &&
              Number.isFinite(item.changePct),
          );
          const positiveCount = valid.filter((item) => item.changePct > 0).length;
          const leaders: MainlineLeaderStock[] = [...valid]
            .sort((a, b) => b.changePct - a.changePct)
            .slice(0, 3)
            .map((item) => ({
              code: item.code ?? item.symbol ?? "",
              name: item.name,
              changePct: item.changePct,
            }))
            .filter((item) => item.code.length > 0);
          enrichmentCache.set(slug, {
            groupName:
              typeof payload.groupName === "string" && payload.groupName.trim()
                ? payload.groupName.trim()
                : null,
            positiveCount,
            observedCount: valid.length,
            leaders,
          });
          return true;
        } catch {
          return false;
        }
      }),
    ).then((results) => {
      if (!cancelled && results.some(Boolean)) {
        setVersion((prev) => prev + 1);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [key]);

  return useMemo(() => {
    void version;
    const map: Record<string, MainlineTopicEnrichment> = {};
    for (const slug of key.split("|").filter(Boolean)) {
      const cached = enrichmentCache.get(slug);
      if (cached) map[slug] = cached;
    }
    return map;
  }, [key, version]);
}
