"use client";

import Link from "next/link";
import { CalendarRange, ChevronRight, Layers, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  TopicCalendarDay,
  TopicCalendarEntry,
  TopicCalendarResponse,
} from "../../api/topic-calendar/route";

let cachedCalendarData: TopicCalendarResponse | null = null;
let inflightCalendarPromise: Promise<TopicCalendarResponse> | null = null;

async function fetchTopicCalendar(): Promise<TopicCalendarResponse> {
  if (cachedCalendarData) return cachedCalendarData;
  if (inflightCalendarPromise) return inflightCalendarPromise;
  inflightCalendarPromise = fetch("/api/topic-calendar", {
    headers: { Accept: "application/json" },
  })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`無法載入題材日曆 (${response.status})`);
      }
      const data = (await response.json()) as TopicCalendarResponse;
      cachedCalendarData = data;
      return data;
    })
    .finally(() => {
      inflightCalendarPromise = null;
    });
  return inflightCalendarPromise;
}

export function prefetchTopicCalendar(): void {
  if (!cachedCalendarData && !inflightCalendarPromise) {
    void fetchTopicCalendar().catch(() => {});
  }
}

type CalendarCell = {
  date: string;
  month: number;
  dayOfMonth: number;
  isMonthMarker: boolean;
  isAltMonth: boolean;
  cellKind: "TRADING" | "BEFORE_WINDOW" | "AFTER_WINDOW" | "HOLIDAY";
  day: TopicCalendarDay | null;
};

type WeekRow = {
  weekKey: string;
  monthAnchors: number[];
  cells: CalendarCell[];
};

function mondayOfUtcDate(dateStr: string): Date {
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  const day = parsed.getUTCDay();
  const offset = day === 0 ? -6 : 1 - day;
  parsed.setUTCDate(parsed.getUTCDate() + offset);
  return parsed;
}

function formatIsoDateUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shortDate(dateStr: string): string {
  const [, month, day] = dateStr.split("-");
  if (!month || !day) return dateStr;
  return `${Number(month)}/${Number(day)}`;
}

function buildWeekdayGrid(days: TopicCalendarDay[]): {
  weeks: WeekRow[];
  months: Array<{ month: number; year: number; key: string }>;
} {
  if (days.length === 0) return { weeks: [], months: [] };
  const byDate = new Map(days.map((day) => [day.date, day]));
  const newestDate = days[0].date;
  const oldestDate = days[days.length - 1].date;

  const firstMonday = mondayOfUtcDate(oldestDate);
  const lastMonday = mondayOfUtcDate(newestDate);

  const weeks: WeekRow[] = [];
  const seenMonths = new Set<string>();
  const months: Array<{ month: number; year: number; key: string }> = [];
  const monthOrder: string[] = [];

  // Chronological top-to-bottom: oldest week first, newest week at the bottom like a real calendar.
  const cursor = new Date(firstMonday.getTime());
  while (cursor.getTime() <= lastMonday.getTime()) {
    const mondayStr = formatIsoDateUtc(cursor);
    const cells: CalendarCell[] = [];
    const weekMonthAnchors: number[] = [];

    for (let offset = 0; offset < 5; offset += 1) {
      const cellDate = new Date(cursor.getTime());
      cellDate.setUTCDate(cellDate.getUTCDate() + offset);
      const iso = formatIsoDateUtc(cellDate);
      const year = cellDate.getUTCFullYear();
      const month = cellDate.getUTCMonth() + 1;
      const dayOfMonth = cellDate.getUTCDate();
      const monthKey = `${year}-${month}`;

      if (!monthOrder.includes(monthKey)) {
        monthOrder.push(monthKey);
      }
      const isAltMonth = monthOrder.indexOf(monthKey) % 2 === 1;

      const dayData = byDate.get(iso) ?? null;
      let cellKind: CalendarCell["cellKind"] = "HOLIDAY";
      if (dayData) {
        cellKind = "TRADING";
      } else if (iso < oldestDate) {
        cellKind = "BEFORE_WINDOW";
      } else if (iso > newestDate) {
        cellKind = "AFTER_WINDOW";
      }

      let isMonthMarker = false;
      if (!seenMonths.has(monthKey) && iso >= oldestDate && iso <= newestDate) {
        seenMonths.add(monthKey);
        months.push({ month, year, key: monthKey });
        isMonthMarker = true;
        weekMonthAnchors.push(month);
      } else if (dayOfMonth === 1) {
        isMonthMarker = true;
      }

      cells.push({
        date: iso,
        month,
        dayOfMonth,
        isMonthMarker,
        isAltMonth,
        cellKind,
        day: dayData,
      });
    }

    weeks.push({
      weekKey: mondayStr,
      monthAnchors: weekMonthAnchors,
      cells,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return { weeks, months };
}

function formatPct(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

export default function TopicCalendarModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<TopicCalendarResponse | null>(cachedCalendarData);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [dedupeByGroup, setDedupeByGroup] = useState(true);
  const [onlyFirstHighlight, setOnlyFirstHighlight] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const loading = open && !data && !error;

  useEffect(() => {
    if (!open || data) return;
    let cancelled = false;
    fetchTopicCalendar()
      .then((payload) => {
        if (cancelled) return;
        setData(payload);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "讀取題材日曆時發生錯誤。");
      });
    return () => {
      cancelled = true;
    };
  }, [open, data, retryTick]);

  // Real calendar convention: newest week sits at the bottom, so scroll to bottom when opened.
  useEffect(() => {
    if (!open || !data) return;
    const frame = window.requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, data]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const { weeks, months } = useMemo(() => buildWeekdayGrid(data?.days ?? []), [data]);

  const selectedMeta = useMemo(() => {
    if (!selectedSlug || !data) return null;
    const appearances: Array<{ date: string; entry: TopicCalendarEntry }> = [];
    for (const day of data.days) {
      const list = dedupeByGroup ? day.dedupedTop3 : day.rawTop3;
      const found = list.find((item) => item.topicSlug === selectedSlug);
      if (found) appearances.push({ date: day.date, entry: found });
    }
    if (appearances.length === 0) return null;
    const latest = appearances[0];
    return {
      topicSlug: selectedSlug,
      topicName: latest.entry.topicName,
      groupName: latest.entry.groupName,
      count: appearances.length,
      latestDate: latest.date,
      latestEntry: latest.entry,
    };
  }, [selectedSlug, data, dedupeByGroup]);

  if (!open) return null;

  const recurring = data
    ? dedupeByGroup
      ? data.topRecurringDeduped
      : data.topRecurringRaw
    : [];
  const firstCount = data
    ? dedupeByGroup
      ? data.firstAppearanceCountDeduped
      : data.firstAppearanceCountRaw
    : 0;

  const jumpToMonth = (month: number) => {
    const target = bodyRef.current?.querySelector(`[data-cal-month="${month}"]`);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div
      className="tp-home-signal-modal-backdrop tp-calendar-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="tp-calendar-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="topic-calendar-modal-title"
      >
        <header className="tp-calendar-header">
          <div className="tp-calendar-header-main">
            <span className="tp-overline">波段資金輪動月曆</span>
            <h2 id="topic-calendar-modal-title">
              <CalendarRange size={22} aria-hidden="true" />
              近 30 日強勢題材日曆
            </h2>
            <p>
              {data?.startDate && data?.endDate
                ? `${data.startDate} ～ ${data.endDate} · 共 ${data.windowTradingDays} 個交易日 · 越新日期越往下排列`
                : "依真實交易月曆由上而下排列，追蹤近 30 日強勢前 3 名題材與首次上榜訊號。"}
            </p>
          </div>
          <div className="tp-calendar-header-right">
            {months.length > 1 && (
              <div className="tp-calendar-month-jumps" role="group" aria-label="快速跳至月份">
                {months.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => jumpToMonth(item.month)}
                  >
                    {item.month} 月
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="tp-calendar-close"
              aria-label="關閉題材日曆"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
              關閉
            </button>
          </div>
        </header>

        <div className="tp-calendar-toolbar">
          <div className="tp-calendar-segmented" role="group" aria-label="前三名排序方式">
            <button
              type="button"
              aria-pressed={dedupeByGroup}
              onClick={() => setDedupeByGroup(true)}
            >
              <Layers size={14} aria-hidden="true" />
              不同題材群 Top 3
            </button>
            <button
              type="button"
              aria-pressed={!dedupeByGroup}
              onClick={() => setDedupeByGroup(false)}
            >
              原始 Top 3
            </button>
          </div>

          <button
            type="button"
            className={`tp-calendar-focus-toggle${onlyFirstHighlight ? " is-active" : ""}`}
            aria-pressed={onlyFirstHighlight}
            onClick={() => setOnlyFirstHighlight((prev) => !prev)}
          >
            <Sparkles size={14} aria-hidden="true" />
            只聚焦首現題材
            {data && <span>{firstCount}</span>}
          </button>

          <div className="tp-calendar-legend" aria-label="日曆圖例">
            <span>
              <b className="tp-cal-badge tp-cal-badge--first">首現</b> 近 30 日首次進榜
            </span>
            <span>
              <b className="tp-cal-badge tp-cal-badge--streak">連N日</b> 連續進榜
            </span>
            <span>
              <b className="tp-cal-peer">+N</b> 同題材群齊揚
            </span>
          </div>
        </div>

        {!loading && !error && recurring.length > 0 && (
          <div className="tp-calendar-recurring">
            <span className="tp-calendar-recurring-label">近 30 日常勝主線</span>
            <div className="tp-calendar-recurring-list">
              {recurring.map((item) => {
                const active = selectedSlug === item.topicSlug;
                return (
                  <button
                    key={item.topicSlug}
                    type="button"
                    className={`tp-calendar-recurring-btn${active ? " is-selected" : ""}`}
                    onClick={() =>
                      setSelectedSlug((prev) => (prev === item.topicSlug ? null : item.topicSlug))
                    }
                  >
                    <strong>{item.topicName}</strong>
                    <small>{item.appearances30d} 日</small>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {selectedMeta && (
          <div className="tp-calendar-inspector" role="status">
            <div className="tp-calendar-inspector-info">
              <span className="tp-calendar-inspector-group">{selectedMeta.groupName}</span>
              <strong>{selectedMeta.topicName}</strong>
              <span className="tp-calendar-inspector-stat">
                近 30 日進榜 <b>{selectedMeta.count}</b> 天 · 最近上榜 {shortDate(selectedMeta.latestDate)}（
                {formatPct(selectedMeta.latestEntry.averageChange)}
                {selectedMeta.latestEntry.positiveCount !== null &&
                selectedMeta.latestEntry.eligibleCount !== null
                  ? `，${selectedMeta.latestEntry.positiveCount}/${selectedMeta.latestEntry.eligibleCount} 檔收紅`
                  : ""}
                ）
              </span>
            </div>
            <div className="tp-calendar-inspector-actions">
              <Link
                href={`/topics/${encodeURIComponent(selectedMeta.topicSlug)}`}
                className="tp-calendar-inspector-link"
                onClick={onClose}
              >
                進入題材頁 <ChevronRight size={15} aria-hidden="true" />
              </Link>
              <button
                type="button"
                className="tp-calendar-inspector-clear"
                onClick={() => setSelectedSlug(null)}
              >
                取消高亮
              </button>
            </div>
          </div>
        )}

        <div className="tp-calendar-body" ref={bodyRef}>
          {loading && (
            <div className="tp-calendar-state" role="status">
              <strong>正在整理近 30 個交易日題材月曆…</strong>
              <p>同步彙整各日母題材去重與首次上榜標記，完成後將自動快取。</p>
            </div>
          )}

          {!loading && error && (
            <div className="tp-calendar-state is-error" role="alert">
              <strong>暫時無法載入題材日曆</strong>
              <p>{error}</p>
              <button
                type="button"
                onClick={() => {
                  cachedCalendarData = null;
                  setError(null);
                  setRetryTick((prev) => prev + 1);
                }}
              >
                重新嘗試
              </button>
            </div>
          )}

          {!loading && !error && weeks.length > 0 && (
            <div className="tp-calendar-sheet">
              <div className="tp-calendar-weekdays" aria-hidden="true">
                <span>
                  <b>週一</b>
                  <small>MON</small>
                </span>
                <span>
                  <b>週二</b>
                  <small>TUE</small>
                </span>
                <span>
                  <b>週三</b>
                  <small>WED</small>
                </span>
                <span>
                  <b>週四</b>
                  <small>THU</small>
                </span>
                <span>
                  <b>週五</b>
                  <small>FRI</small>
                </span>
              </div>
              <div className="tp-calendar-weeks">
                {weeks.map((week) => (
                  <div
                    className="tp-calendar-week-row"
                    key={week.weekKey}
                    data-cal-month={week.monthAnchors[0]}
                  >
                    {week.cells.map((cell) => {
                      const { date, day, month, dayOfMonth, isMonthMarker, isAltMonth, cellKind } = cell;
                      const isLatestDay = date === data?.endDate;

                      if (!day) {
                        const emptyLabel =
                          cellKind === "HOLIDAY"
                            ? "休市"
                            : cellKind === "AFTER_WINDOW"
                              ? "尚未開盤"
                              : "";
                        return (
                          <div
                            className={`tp-calendar-cell is-empty${isAltMonth ? " is-alt-month" : ""}`}
                            key={date}
                          >
                            <div className="tp-calendar-cell-head">
                              <time dateTime={date} className="tp-cal-date-num">
                                {isMonthMarker && <span className="tp-cal-month-chip">{month}月</span>}
                                <span>{dayOfMonth}</span>
                              </time>
                              {emptyLabel && <span className="tp-cal-empty-note">{emptyLabel}</span>}
                            </div>
                          </div>
                        );
                      }

                      const entries = dedupeByGroup ? day.dedupedTop3 : day.rawTop3;
                      return (
                        <article
                          className={`tp-calendar-cell${isAltMonth ? " is-alt-month" : ""}${
                            isLatestDay ? " is-latest" : ""
                          }`}
                          key={date}
                        >
                          <div className="tp-calendar-cell-head">
                            <time dateTime={date} className="tp-cal-date-num">
                              {isMonthMarker && <span className="tp-cal-month-chip">{month}月</span>}
                              <span className={isLatestDay ? "tp-cal-day-circle" : undefined}>
                                {dayOfMonth}
                              </span>
                            </time>
                            {isLatestDay && <span className="tp-cal-today-tag">最新收盤</span>}
                          </div>
                          <ol className="tp-calendar-day-list">
                            {entries.map((entry) => {
                              const isSelected = selectedSlug === entry.topicSlug;
                              const isDimmedBySelection =
                                selectedSlug !== null && selectedSlug !== entry.topicSlug;
                              const isDimmedByFirst = onlyFirstHighlight && !entry.isFirstIn30d;
                              const dimmed = isDimmedBySelection || isDimmedByFirst;
                              return (
                                <li key={`${date}-${entry.topicSlug}`}>
                                  <button
                                    type="button"
                                    className={`tp-calendar-entry${
                                      entry.isFirstIn30d ? " is-first" : ""
                                    }${isSelected ? " is-selected" : ""}${
                                      dimmed ? " is-dimmed" : ""
                                    }`}
                                    title={`${entry.topicName}（${entry.groupName}）· 當日平均 ${formatPct(entry.averageChange)}${
                                      entry.positiveCount !== null && entry.eligibleCount !== null
                                        ? ` · ${entry.positiveCount}/${entry.eligibleCount} 檔收紅`
                                        : ""
                                    }${
                                      entry.groupPeerCount > 0
                                        ? ` · 同群另有 ${entry.groupPeerCount} 個強勢子題材`
                                        : ""
                                    }`}
                                    onClick={() =>
                                      setSelectedSlug((prev) =>
                                        prev === entry.topicSlug ? null : entry.topicSlug,
                                      )
                                    }
                                  >
                                    <span className="tp-cal-rank">{entry.rank}</span>
                                    <span className="tp-cal-main">
                                      <span className="tp-cal-name-row">
                                        <strong>{entry.topicName}</strong>
                                        {entry.isFirstIn30d ? (
                                          <b className="tp-cal-badge tp-cal-badge--first">首現</b>
                                        ) : entry.streakDays >= 2 ? (
                                          <b className="tp-cal-badge tp-cal-badge--streak">
                                            連{entry.streakDays}日
                                          </b>
                                        ) : null}
                                      </span>
                                      <span className="tp-cal-sub-row">
                                        <span className="tp-cal-group">{entry.groupName}</span>
                                        {dedupeByGroup && entry.groupPeerCount > 0 && (
                                          <span className="tp-cal-peer">
                                            +{entry.groupPeerCount}
                                          </span>
                                        )}
                                        <em
                                          className={
                                            entry.averageChange > 0
                                              ? "is-up"
                                              : entry.averageChange < 0
                                                ? "is-down"
                                                : ""
                                          }
                                        >
                                          {formatPct(entry.averageChange)}
                                        </em>
                                      </span>
                                    </span>
                                  </button>
                                </li>
                              );
                            })}
                          </ol>
                        </article>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
