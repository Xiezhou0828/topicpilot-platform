"use client";

import Link from "next/link";
import { Activity, CircleHelp, Crown, RefreshCw, Search, Sprout, Star, TrendingDown, TrendingUp, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTopicFavoritesState } from "../FavoriteButton";
import { fetchTopics, type TopicResource, type TopicSummary } from "../../lib/topic-api";
import { getTopicKnowledge, knowledgeSearchText } from "../../lib/topic-knowledge";
import { GRADE_LABELS, GRADE_ORDER, OVERVIEW_BASE_LABEL, lifecycleDisplayForOverview, lifecycleStageForOverview, type OverviewLifecycleDisplay, type OverviewLifecycleStage, type StrengthView, type TopicGrade, validGrade } from "../../lib/topic-presentation";
import TodayMarketLoadingStage from "./TodayMarketLoadingStage";
import { AppShell, Card, DataState, EmptyState, PageContainer } from "./V2Foundation";
import "./topic-list-layout-a.css";

type GradeFilter = "全部" | TopicGrade;
type LifecycleFilter = "全部" | OverviewLifecycleDisplay;
type SortMode = "strength" | "name";
type DrawerKind = "map" | "lifecycle" | "guide" | null;
type MapTopic = TopicSummary;

const EMPTY_TOPIC_LIST: TopicSummary[] = [];
const MAX_VISIBLE_MAP_TOPICS = 10;
const MAX_VISIBLE_LIFECYCLE_TOPICS = 3;
const TOPICS_PAGE_SIZE = 20;
const TOPIC_LOADING_CAPTIONS = ["接收今日題材資料…", "整理強度與生命週期…", "準備完整題材清單…"];

const LIFECYCLE_STAGES: Array<{ stage: OverviewLifecycleStage; icon: typeof Sprout }> = [
  { stage: "萌芽", icon: Sprout },
  { stage: "發酵", icon: Activity },
  { stage: "主升", icon: TrendingUp },
  { stage: "成熟", icon: Crown },
  { stage: "衰退", icon: TrendingDown },
];

const GUIDE = [
  ["今日題材強度", "在自身強度與相對市場之間切換，從 S／A／B／D 四條泳道快速進入題材。"],
  ["強度與生命週期", "自身強度與相對市場描述不同面向；生命週期則描述題材目前所處的階段。"],
  ["探索題材", "可以用名稱或別名搜尋，也能依生命週期、強度與收藏篩選。"],
  ["資料尚未提供", "沒有正式判斷的欄位會保留為尚未提供，不會用其他數值代替。"],
] as const;

function gradeForTopic(topic: TopicSummary, view: StrengthView): TopicGrade | null {
  return validGrade(view === "ABSOLUTE"
    ? topic.formalStrength?.absolute.grade ?? topic.grade
    : topic.formalStrength?.relative.grade);
}

function lifecycleForTopic(topic: TopicSummary): OverviewLifecycleDisplay | null {
  return lifecycleDisplayForOverview(topic.lifecycle);
}

function candidateForTopic(topic: TopicSummary): OverviewLifecycleStage | null {
  return topic.lifecycle?.candidateStage
    ? lifecycleStageForOverview(topic.lifecycle.candidateStage)
    : null;
}

function TopicDrawer({
  kind,
  title,
  onClose,
  children,
  query,
  onQueryChange,
}: {
  kind: Exclude<DrawerKind, null>;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  query?: string;
  onQueryChange?: (value: string) => void;
}) {
  return <div className="tp-topic-v1-drawer-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <aside className="tp-topic-v1-drawer" role="dialog" aria-modal="true" aria-label={title} data-drawer-kind={kind}>
      <header className="tp-topic-v1-drawer-header">
        <div><p className="tp-overline">TopicPilot</p><h2>{title}</h2></div>
        <button type="button" className="tp-topic-v1-close" onClick={onClose} aria-label="關閉"><X size={18} /></button>
      </header>
      {onQueryChange && <label className="tp-topic-v1-drawer-search"><Search size={16} aria-hidden="true" /><input autoFocus value={query ?? ""} onChange={(event) => onQueryChange(event.target.value)} placeholder="搜尋題材名稱或別名" /></label>}
      <div className="tp-topic-v1-drawer-body">{children}</div>
    </aside>
  </div>;
}

function MapCard({ topic }: { topic: MapTopic }) {
  return <Link href={`/topics/${topic.slug}`} className="tp-topic-v1-map-card" title={topic.name}>
    <span className="tp-topic-v1-map-card-top"><b>{topic.name}</b></span>
  </Link>;
}

function TopicMap({
  topics,
  view,
  onViewChange,
  onOpenDrawer,
}: {
  topics: MapTopic[];
  view: StrengthView;
  onViewChange: (view: StrengthView) => void;
  onOpenDrawer: (grade: TopicGrade) => void;
}) {
  const lanes = GRADE_ORDER.map((grade) => ({
    grade,
    topics: topics.filter((topic) => gradeForTopic(topic, view) === grade),
  }));
  const evaluatedCount = lanes.reduce((sum, lane) => sum + lane.topics.length, 0);
  const unavailableCount = topics.length - evaluatedCount;

  return <section className="tp-topic-v1-section tp-topic-v1-map-section" aria-labelledby="topic-v1-map-title">
    <div className="tp-topic-v1-section-heading tp-topic-v1-map-heading">
      <h2 id="topic-v1-map-title">今日題材強度</h2>
      <div className="tp-topic-v1-map-controls" role="group" aria-label="今日題材視圖">
        <button type="button" className={view === "ABSOLUTE" ? "is-active" : ""} aria-pressed={view === "ABSOLUTE"} onClick={() => onViewChange("ABSOLUTE")}>自身強度</button>
        <button type="button" className={view === "RELATIVE" ? "is-active" : ""} aria-pressed={view === "RELATIVE"} onClick={() => onViewChange("RELATIVE")}>相對市場</button>
      </div>
    </div>
    <div className="tp-topic-grade-distribution" role="img" aria-label={evaluatedCount
      ? "強度分布：" + lanes.map(({ grade, topics: items }) => grade + " 級 " + items.length + " 個").join("，")
      : "今日尚無正式強度分級"}>
      {lanes.map(({ grade, topics: items }) => items.length > 0 && <span aria-hidden="true" className={"tp-topic-grade-segment tp-grade-" + grade.toLowerCase()} key={grade} style={{ flexGrow: items.length }} title={grade + " 級：" + items.length + " 個題材"} />)}
    </div>
    <div className="tp-topic-v1-lanes">
      {lanes.map((lane) => <section className={`tp-topic-v1-lane tp-grade-${lane.grade.toLowerCase()}`} key={lane.grade} aria-labelledby={`topic-v1-lane-${lane.grade}`}>
        <header><strong id={`topic-v1-lane-${lane.grade}`}>{lane.grade}</strong><span>{GRADE_LABELS[view][lane.grade]}</span><small className="tp-topic-v1-lane-count" aria-label={`${lane.topics.length} 個題材`}>{lane.topics.length}</small></header>
        <div className="tp-topic-v1-lane-cards">
          {lane.topics.slice(0, MAX_VISIBLE_MAP_TOPICS).map((topic) => <MapCard topic={topic} key={topic.slug} />)}
          {lane.topics.length === 0 && <span className="tp-topic-v1-empty">今日暫無題材</span>}
        </div>
        {lane.topics.length >= MAX_VISIBLE_MAP_TOPICS && <div className="tp-topic-v1-lane-footer"><span>顯示 {Math.min(lane.topics.length, MAX_VISIBLE_MAP_TOPICS)} / {lane.topics.length} 個</span>{lane.topics.length > MAX_VISIBLE_MAP_TOPICS && <button type="button" onClick={() => onOpenDrawer(lane.grade)}>查看全部 →</button>}</div>}
      </section>)}
    </div>
    {unavailableCount > 0 && <p className="tp-topic-v1-unavailable-note">{unavailableCount} 個題材的{view === "ABSOLUTE" ? "自身強度" : "相對市場"}判斷尚未提供，未納入分布。</p>}
  </section>;
}

function LifecycleBoard({ topics, onOpenDrawer }: { topics: TopicSummary[]; onOpenDrawer: (stage: OverviewLifecycleStage) => void }) {
  const baseCount = topics.filter((topic) => lifecycleForTopic(topic) === OVERVIEW_BASE_LABEL).length;
  const unavailableCount = topics.filter((topic) => lifecycleForTopic(topic) === null).length;
  return <section className="tp-topic-v1-section tp-topic-v1-lifecycle-section" aria-labelledby="topic-v1-lifecycle-title">
    <div className="tp-topic-v1-section-heading"><h2 id="topic-v1-lifecycle-title">題材生命週期</h2></div>
    <div className="tp-topic-v1-lifecycle-board">
      {LIFECYCLE_STAGES.map(({ stage, icon: Icon }) => {
        const items = topics.filter((topic) => lifecycleForTopic(topic) === stage);
        const visible = items.slice(0, MAX_VISIBLE_LIFECYCLE_TOPICS);
        return <section className="tp-topic-v1-lifecycle-column" key={stage}>
          <header><span className="tp-topic-v1-lifecycle-icon"><Icon size={17} aria-hidden="true" /></span><div><h3>{stage}</h3><small className="tp-topic-v1-lifecycle-count">{items.length} 個題材</small></div></header>
          <div className="tp-topic-v1-lifecycle-items">
            {visible.map((topic) => <Link href={`/topics/${topic.slug}`} key={topic.slug} className="tp-topic-v1-lifecycle-item" title={topic.name}><span><b>{topic.name}</b><small>{topic.lifecycle?.currentStageTradingDays == null ? "第 N 日尚未提供" : `第 ${topic.lifecycle.currentStageTradingDays} 日`}{candidateForTopic(topic) ? ` · 觀察 ${candidateForTopic(topic)}` : ""}</small></span></Link>)}
            {items.length === 0 && <span className="tp-topic-v1-empty">今日暫無題材</span>}
          </div>
          {items.length > MAX_VISIBLE_LIFECYCLE_TOPICS && <button type="button" className="tp-topic-v1-more-button" onClick={() => onOpenDrawer(stage)}>查看另外 {items.length - visible.length} 個 →</button>}
        </section>;
      })}
    </div>
    {baseCount > 0 && <p className="tp-topic-v1-unavailable-note">{baseCount} 個題材已正式判定為{OVERVIEW_BASE_LABEL}，尚未進入上述五階段。</p>}
    {unavailableCount > 0 && <p className="tp-topic-v1-unavailable-note">{unavailableCount} 個題材的生命週期判斷尚未提供。</p>}
  </section>;
}

function ParentNav({
  parents,
  selected,
  favoriteOnly,
  onSelect,
  onFavoriteSelect,
}: {
  parents: Array<{ slug: string; name: string; count: number }>;
  selected: string | null;
  favoriteOnly: boolean;
  onSelect: (slug: string | null) => void;
  onFavoriteSelect: () => void;
}) {
  return <>
    <nav className="tp-topic-v1-parent-nav" aria-label="題材分類">
      <button type="button" className={favoriteOnly ? "is-active" : ""} aria-pressed={favoriteOnly} onClick={onFavoriteSelect}><span>★ 我的關注</span></button>
      <button type="button" className={!favoriteOnly && selected === null ? "is-active" : ""} aria-pressed={!favoriteOnly && selected === null} onClick={() => onSelect(null)}>全部題材</button>
      <span className="tp-topic-v1-parent-divider" aria-hidden="true" />
      {parents.map((parent) => <button type="button" key={parent.slug} className={!favoriteOnly && selected === parent.slug ? "is-active" : ""} aria-pressed={!favoriteOnly && selected === parent.slug} onClick={() => onSelect(parent.slug)}><span>{parent.name}</span><small>{parent.count}</small></button>)}
    </nav>
    <label className="tp-topic-v1-parent-select"><span>題材分類</span><select value={favoriteOnly ? "__favorites__" : selected ?? ""} onChange={(event) => event.target.value === "__favorites__" ? onFavoriteSelect() : onSelect(event.target.value || null)}><option value="">全部題材</option><option value="__favorites__">★ 我的關注</option>{parents.map((parent) => <option value={parent.slug} key={parent.slug}>{parent.name}（{parent.count}）</option>)}</select></label>
  </>;
}

function ExplorationRow({ topic, view, favorite, onToggleFavorite }: { topic: TopicSummary; view: StrengthView; favorite: boolean; onToggleFavorite: () => void }) {
  const grade = gradeForTopic(topic, view);
  const lifecycle = lifecycleForTopic(topic);
  return <tr>
    <th scope="row"><Link href={"/topics/" + topic.slug} className="tp-topic-v1-explore-main" title={topic.name}><span><b>{topic.name}</b><small>{topic.groupName ?? "題材"}</small></span></Link></th>
    <td>{grade ? <span className={"tp-chip tp-grade-chip tp-grade-" + grade.toLowerCase()}>{grade}｜{GRADE_LABELS[view][grade]}</span> : <span className="tp-topic-v1-muted">尚未提供</span>}</td>
    <td>{lifecycle ?? <span className="tp-topic-v1-muted">尚未提供</span>}</td>
    <td><button type="button" className={"tp-topic-v1-favorite" + (favorite ? " is-active" : "")} aria-label={(favorite ? "取消收藏 " : "收藏 ") + topic.name} aria-pressed={favorite} onClick={onToggleFavorite}><Star size={17} fill={favorite ? "currentColor" : "none"} /></button></td>
  </tr>;
}

function GuideDrawer({ onClose }: { onClose: () => void }) {
  return <TopicDrawer kind="guide" title="使用說明" onClose={onClose}>{GUIDE.map(([title, body]) => <section className="tp-topic-v1-guide-section" key={title}><h3>{title}</h3><p>{body}</p></section>)}</TopicDrawer>;
}

export default function TopicListPage() {
  const [resource, setResource] = useState<TopicResource<TopicSummary[]> | null>(null);
  const [refreshSequence, setRefreshSequence] = useState(0);
  const [refreshOutcome, setRefreshOutcome] = useState({ sequence: 0, error: false });
  const refreshing = refreshSequence > refreshOutcome.sequence;
  const refreshFailed = !refreshing && refreshOutcome.error;
  const [query, setQuery] = useState("");
  const [strengthView, setStrengthView] = useState<StrengthView>("ABSOLUTE");
  const [gradeFilter, setGradeFilter] = useState<GradeFilter>("全部");
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>("全部");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [selectedParent, setSelectedParent] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>("strength");
  const [page, setPage] = useState(1);
  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [drawerQuery, setDrawerQuery] = useState("");
  const [mapDrawerGrade, setMapDrawerGrade] = useState<TopicGrade | null>(null);
  const [lifecycleDrawerStage, setLifecycleDrawerStage] = useState<OverviewLifecycleStage | null>(null);
  const { slugs: favoriteSlugs, toggle: toggleTopicFavorite } = useTopicFavoritesState();
  const favorites = useMemo(() => new Set(favoriteSlugs), [favoriteSlugs]);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = refreshSequence > 0;

    const receive = (next: TopicResource<TopicSummary[]>) => {
      if (controller.signal.aborted) return;
      const failed = next.source === "unavailable";
      setResource((previous) => refresh && failed && previous?.data ? previous : next);
      if (refresh) setRefreshOutcome({ sequence: refreshSequence, error: failed });
    };

    void fetchTopics({ signal: controller.signal, refresh, onUpdate: receive }).then(receive, () => {
      receive({ source: "unavailable", data: null, error: "目前無法取得正式題材清單，請稍後再試。" });
    });

    return () => controller.abort();
  }, [refreshSequence]);
  useEffect(() => {
    if (!drawer) return;
    const handler = (event: KeyboardEvent) => { if (event.key === "Escape") setDrawer(null); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [drawer]);

  const topics = resource?.data ?? EMPTY_TOPIC_LIST;
  const overviewTopics = useMemo(() => topics.filter((topic) => topic.kind === "LEAF"), [topics]);
  const parents = useMemo(() => {
    const counts = new Map<string, { slug: string; name: string; count: number }>();
    overviewTopics.forEach((topic) => topic.hierarchy.parents.forEach((parent) => {
      const current = counts.get(parent.slug) ?? { slug: parent.slug, name: parent.name, count: 0 };
      current.count += 1;
      counts.set(parent.slug, current);
    }));
    return Array.from(counts.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-TW"));
  }, [overviewTopics]);
  const normalizedQuery = query.trim().toLocaleLowerCase("zh-TW");
  const filteredTopics = useMemo(() => {
    const result = overviewTopics.filter((topic) => {
      const knowledge = getTopicKnowledge(topic);
      const searchText = `${topic.name} ${topic.groupName ?? ""} ${knowledgeSearchText(knowledge)}`.toLocaleLowerCase("zh-TW");
      const grade = gradeForTopic(topic, strengthView);
      const parentMatches = selectedParent === null || topic.hierarchy.parents.some((parent) => parent.slug === selectedParent);
      const gradeMatches = gradeFilter === "全部" || grade === gradeFilter;
      const lifecycle = lifecycleForTopic(topic);
      return parentMatches && gradeMatches && (lifecycleFilter === "全部" || lifecycle === lifecycleFilter) && (!favoriteOnly || favorites.has(topic.slug)) && (!normalizedQuery || searchText.includes(normalizedQuery));
    });
    return sortMode === "name" ? [...result].sort((a, b) => a.name.localeCompare(b.name, "zh-TW")) : result;
  }, [favoriteOnly, favorites, gradeFilter, lifecycleFilter, normalizedQuery, overviewTopics, selectedParent, sortMode, strengthView]);

  function openMapDrawer(grade: TopicGrade) { setMapDrawerGrade(grade); setLifecycleDrawerStage(null); setDrawerQuery(""); setDrawer("map"); }
  function openLifecycleDrawer(stage: OverviewLifecycleStage) { setLifecycleDrawerStage(stage); setMapDrawerGrade(null); setDrawerQuery(""); setDrawer("lifecycle"); }
  function refreshTopics() { setRefreshSequence((sequence) => sequence + 1); }
  function selectParent(slug: string | null) { setSelectedParent(slug); setFavoriteOnly(false); setPage(1); }
  function selectFavorites() { setSelectedParent(null); setFavoriteOnly((value) => !value); setPage(1); }

  const pageCount = Math.max(1, Math.ceil(filteredTopics.length / TOPICS_PAGE_SIZE));
  const activePage = Math.min(pageCount, page);
  const pageTopics = filteredTopics.slice((activePage - 1) * TOPICS_PAGE_SIZE, activePage * TOPICS_PAGE_SIZE);

  const mapDrawerTopics = overviewTopics.filter((topic) => gradeForTopic(topic, strengthView) === mapDrawerGrade && (!drawerQuery.trim() || `${topic.name} ${topic.groupName ?? ""}`.toLocaleLowerCase("zh-TW").includes(drawerQuery.trim().toLocaleLowerCase("zh-TW"))));
  const lifecycleDrawerTopics = overviewTopics.filter((topic) => lifecycleForTopic(topic) === lifecycleDrawerStage && (!drawerQuery.trim() || topic.name.toLocaleLowerCase("zh-TW").includes(drawerQuery.trim().toLocaleLowerCase("zh-TW"))));

  return <AppShell currentPath="/topics"><PageContainer title="題材" hideHeader className="tp-topic-overview-page tp-topic-v1-page tp-topic-layout-a">
    {!resource && <TodayMarketLoadingStage title="正在載入題材總覽" captions={TOPIC_LOADING_CAPTIONS} ariaLabel="正在載入正式題材清單" />}
    {resource?.source === "unavailable" && <Card className="tp-topic-data-card"><DataState state="UNAVAILABLE" /><EmptyState title="正式題材清單目前無法取得" description={resource.error ?? "請稍後再試。"} /><button type="button" className="tp-topic-v1-guide-button" onClick={refreshTopics} disabled={refreshing}><RefreshCw size={16} aria-hidden="true" />{refreshing ? "更新中…" : "重新整理"}</button></Card>}
    {resource?.data && <>
      <header className="tp-topic-v1-intro"><div className="tp-topic-v1-title-line"><h1>題材總覽</h1><span className="tp-topic-v1-count" aria-label={`共 ${overviewTopics.length} 個題材`}>共 <strong>{overviewTopics.length}</strong> 個題材</span><span className="tp-topic-v1-info" title="題材總覽資訊" aria-hidden="true">i</span></div><div className="tp-topic-overview-actions"><button type="button" className="tp-topic-v1-guide-button" onClick={refreshTopics} disabled={refreshing}><RefreshCw size={16} aria-hidden="true" />{refreshing ? "更新中…" : "重新整理"}</button><button type="button" className="tp-topic-v1-guide-button" onClick={() => setDrawer("guide")}><CircleHelp size={17} />使用說明</button></div></header>
      {refreshFailed && <p className="tp-topic-v1-unavailable-note" role="status">更新未完成，目前仍顯示上次取得的正式資料。</p>}
      <TopicMap topics={overviewTopics} view={strengthView} onViewChange={(view) => { setStrengthView(view); setPage(1); }} onOpenDrawer={openMapDrawer} />
      <LifecycleBoard topics={overviewTopics} onOpenDrawer={openLifecycleDrawer} />
      <section className="tp-topic-v1-exploration" aria-labelledby="topic-v1-exploration-title">
        <div className="tp-topic-explore-intro"><p className="tp-overline">完整題材清單</p><h2 id="topic-v1-exploration-title">探索題材</h2><p>依分類與條件整理清單，持續追蹤你關心的方向。</p></div>
        <ParentNav parents={parents} selected={selectedParent} favoriteOnly={favoriteOnly} onSelect={selectParent} onFavoriteSelect={selectFavorites} />
        <div className="tp-topic-explore-search">
          <label className="tp-search-input"><Search size={17} aria-hidden="true" /><input aria-label="搜尋題材名稱或別名" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} placeholder="搜尋題材名稱或別名" /></label>
          <select aria-label="排序" value={sortMode} onChange={(event) => { setSortMode(event.target.value as SortMode); setPage(1); }}><option value="strength">今日強度</option><option value="name">名稱</option></select>
        </div>
        <div className="tp-topic-chips" role="group" aria-label="強度篩選">
          <span>強度</span>
          <button type="button" aria-pressed={gradeFilter === "全部"} onClick={() => { setGradeFilter("全部"); setPage(1); }}>全部</button>
          {GRADE_ORDER.map((grade) => <button type="button" key={grade} aria-pressed={gradeFilter === grade} onClick={() => { setGradeFilter(grade); setPage(1); }}>{grade}｜{GRADE_LABELS[strengthView][grade]}</button>)}
        </div>
        <div className="tp-topic-chips" role="group" aria-label="生命週期篩選">
          <span>週期</span>
          <button type="button" aria-pressed={lifecycleFilter === "全部"} onClick={() => { setLifecycleFilter("全部"); setPage(1); }}>全部</button>
          <button type="button" aria-pressed={lifecycleFilter === OVERVIEW_BASE_LABEL} onClick={() => { setLifecycleFilter(OVERVIEW_BASE_LABEL); setPage(1); }}>{OVERVIEW_BASE_LABEL}</button>
          {LIFECYCLE_STAGES.map(({ stage }) => <button type="button" key={stage} aria-pressed={lifecycleFilter === stage} onClick={() => { setLifecycleFilter(stage); setPage(1); }}>{stage}</button>)}
        </div>
        <p className="tp-topic-v1-result-summary" role="status">{filteredTopics.length} 個題材</p>
        {pageTopics.length > 0 ? <>
          <div className="tp-topic-table-scroll">
            <table className="tp-topic-overview-table" aria-label="符合篩選條件的題材">
              <thead><tr><th scope="col">題材</th><th scope="col">{strengthView === "ABSOLUTE" ? "自身強度" : "相對市場"}</th><th scope="col">生命週期</th><th scope="col">收藏</th></tr></thead>
              <tbody>{pageTopics.map((topic) => <ExplorationRow key={topic.slug} topic={topic} view={strengthView} favorite={favorites.has(topic.slug)} onToggleFavorite={() => { if (favoriteOnly) setPage(1); toggleTopicFavorite(topic.slug, { displayLabel: topic.name }); }} />)}</tbody>
            </table>
          </div>
          <nav className="tp-topic-table-pagination" aria-label="題材清單分頁">
            <button type="button" disabled={activePage === 1} onClick={() => setPage(activePage - 1)}>上一頁</button>
            <span aria-live="polite" aria-atomic="true">第 {activePage} / {pageCount} 頁</span>
            <button type="button" disabled={activePage === pageCount} onClick={() => setPage(activePage + 1)}>下一頁</button>
          </nav>
        </> : <EmptyState title="找不到符合條件的題材" description="請放寬搜尋或篩選條件。" />}
      </section>
      <details className="tp-topic-source-footer">
        <summary>資料來源與顯示說明</summary>
        <p>題材名稱及分類來自 TopicPilot 正式題材資料。強度與生命週期依已發布的盤後結果顯示，缺值維持尚未提供，不納入強度分布。</p>
      </details>
    </>}
    {drawer === "guide" && <GuideDrawer onClose={() => setDrawer(null)} />}
    {drawer === "map" && mapDrawerGrade && <TopicDrawer kind="map" title={`${mapDrawerGrade} ${GRADE_LABELS[strengthView][mapDrawerGrade]} · ${mapDrawerTopics.length} 個題材`} onClose={() => setDrawer(null)} query={drawerQuery} onQueryChange={setDrawerQuery}>{mapDrawerTopics.length ? mapDrawerTopics.map((topic) => <MapCard key={topic.slug} topic={topic} />) : <EmptyState title="今日暫無題材" description="目前沒有符合搜尋條件的題材。" />}</TopicDrawer>}
    {drawer === "lifecycle" && lifecycleDrawerStage && <TopicDrawer kind="lifecycle" title={`${lifecycleDrawerStage} · ${lifecycleDrawerTopics.length} 個題材`} onClose={() => setDrawer(null)} query={drawerQuery} onQueryChange={setDrawerQuery}>{lifecycleDrawerTopics.length ? lifecycleDrawerTopics.map((topic) => <Link href={`/topics/${topic.slug}`} key={topic.slug} className="tp-topic-v1-drawer-row" title={topic.name}><span><b>{topic.name}</b><small>{topic.lifecycle?.currentStageTradingDays == null ? "第 N 日尚未提供" : `第 ${topic.lifecycle.currentStageTradingDays} 日`}{candidateForTopic(topic) ? ` · 觀察 ${candidateForTopic(topic)}` : ""}</small></span></Link>) : <EmptyState title="今日暫無題材" description="目前沒有符合搜尋條件的題材。" />}</TopicDrawer>}
  </PageContainer></AppShell>;
}
