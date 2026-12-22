"use client";

import Link from "next/link";
import { ChevronRight, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { useTopicFavoritesState } from "../FavoriteButton";
import { fetchTopic, fetchTopicHistory, fetchTopicResearch, type TopicResearchRead, type TopicDetail, type TopicHistoryPoint, type TopicLifecycle, type TopicResource, type TopicSource } from "../../lib/topic-api";
import { getTopicKnowledge } from "../../lib/topic-knowledge";
import { DETAIL_LIFECYCLE_STAGES, formalAbsoluteGrade, formalAbsoluteScore, formalRelativeGrade, formalRelativeScore, GRADE_LABELS, lifecycleStageForDetail } from "../../lib/topic-presentation";
import { AppShell, Card, DataState, EmptyState, PageContainer, RoleChip, Table } from "./V2Foundation";

function TopicSectionHeading({ title, description }: { title: string; description: string }) {
  return <div className="tp-topic-v1-section-heading"><div><h2>{title}</h2><p>{description}</p></div></div>;
}

function scoreDisplay(value: number | null): string {
  return value === null ? "尚未提供" : Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function strengthCopy(topic: TopicDetail, view: "ABSOLUTE" | "RELATIVE"): string {
  const grade = view === "ABSOLUTE" ? formalAbsoluteGrade(topic) : formalRelativeGrade(topic);
  const score = view === "ABSOLUTE" ? formalAbsoluteScore(topic) : formalRelativeScore(topic);
  if (!grade && score === null) return "尚未提供";
  return `${scoreDisplay(score)} · ${grade ? `${grade} ${GRADE_LABELS[view][grade as keyof typeof GRADE_LABELS["ABSOLUTE"]]}` : "分類尚未提供"}`;
}

function currentStage(lifecycle: TopicLifecycle | undefined): ReturnType<typeof lifecycleStageForDetail> {
  if (!lifecycle || !["AVAILABLE", "FORMAL_AVAILABLE", "SHADOW_AVAILABLE"].includes(lifecycle.dataStatus)) return null;
  return lifecycleStageForDetail(lifecycle.currentStage);
}

function candidateStage(lifecycle: TopicLifecycle | undefined): ReturnType<typeof lifecycleStageForDetail> {
  if (!lifecycle || !["AVAILABLE", "FORMAL_AVAILABLE", "SHADOW_AVAILABLE"].includes(lifecycle.dataStatus)) return null;
  return lifecycleStageForDetail(lifecycle.candidateStage);
}

function dayCopy(day: number | null | undefined): string {
  return day == null ? "第 N 日尚未提供" : `第 ${day} 日`;
}

function dateCopy(value: string | null | undefined): string {
  return value ? value.replace(/-/g, "/") : "尚未提供";
}

function Hero({ topic, favorite, onToggle }: { topic: TopicDetail; favorite: boolean; onToggle: () => void }) {
  const lifecycle = currentStage(topic.lifecycle);
  return <header className="tp-topic-v1-detail-hero">
    <nav className="tp-topic-breadcrumb" aria-label="題材路徑"><Link href="/topics">題材</Link><span aria-hidden="true">›</span>{topic.groupName && <><span>{topic.groupName}</span><span aria-hidden="true">›</span></>}<strong>{topic.name}</strong></nav>
    <div className="tp-topic-v1-detail-title-row"><div><p className="tp-overline">題材研究</p><h1>{topic.name}</h1><p className="tp-topic-v1-detail-subtitle">整理今日強度、階段與題材成分，作為後續研究入口。</p></div><button type="button" className={`tp-topic-favorite ${favorite ? "is-active" : ""}`} aria-label={favorite ? `取消收藏 ${topic.name}` : `收藏題材 ${topic.name}`} aria-pressed={favorite} onClick={onToggle}><Star size={18} fill={favorite ? "currentColor" : "none"} />{favorite ? "已收藏" : "收藏題材"}</button></div>
    {topic.kind === "PARENT" ? <div className="tp-topic-v1-detail-meta"><span>子題材</span><strong>{topic.hierarchy.children.length} 個</strong></div> : <div className="tp-topic-v1-detail-metrics"><div><span>自身強度</span><strong>{strengthCopy(topic, "ABSOLUTE")}</strong></div><div><span>相對市場</span><strong>{strengthCopy(topic, "RELATIVE")}</strong></div><div><span>生命週期</span><strong>{lifecycle ?? "尚未提供"}</strong><small>{lifecycle ? dayCopy(topic.lifecycle?.currentStageTradingDays) : "暫無正式判斷"}</small></div></div>}
  </header>;
}

function judgementCopy(topic: TopicDetail): { title: string; body: string } {
  const absoluteGrade = formalAbsoluteGrade(topic);
  const relativeGrade = formalRelativeGrade(topic);
  const lifecycle = currentStage(topic.lifecycle);
  const candidate = candidateStage(topic.lifecycle);
  const absoluteText = absoluteGrade ? `${absoluteGrade} ${GRADE_LABELS.ABSOLUTE[absoluteGrade as keyof typeof GRADE_LABELS.ABSOLUTE]}` : "自身強度尚未提供";
  const title = absoluteText !== "自身強度尚未提供" && lifecycle
    ? `${absoluteText}延續，題材處於${lifecycle}`
    : lifecycle
      ? `題材目前處於${lifecycle}`
      : "今日判讀資料尚未完整提供";
  const parts = [`自身強度 ${strengthCopy(topic, "ABSOLUTE")}。`];
  if (lifecycle) parts.push(`目前處於${lifecycle}${topic.lifecycle?.currentStageTradingDays == null ? "" : `第 ${topic.lifecycle.currentStageTradingDays} 日`}。`);
  if (candidate && candidate !== lifecycle) parts.push(`下一階段觀察：${candidate}。`);
  if (relativeGrade) parts.push(`相對市場 ${relativeGrade} ${GRADE_LABELS.RELATIVE[relativeGrade as keyof typeof GRADE_LABELS.RELATIVE]}。`);
  else parts.push("相對市場資料尚未提供，因此暫不判讀市場領先程度。");
  return { title, body: parts.join(" ") };
}

function TodayJudgementSection({ topic }: { topic: TopicDetail }) {
  if (topic.kind === "PARENT") return <section className="tp-topic-v1-section tp-topic-v1-parent-state"><TopicSectionHeading title="題材子分類" description="從下方子題材進入個別的今日判讀。" /><div className="tp-topic-v1-child-links">{topic.hierarchy.children.map((child) => <Link href={`/topics/${child.slug}`} key={child.slug}>{child.name}<ChevronRight size={16} aria-hidden="true" /></Link>)}</div></section>;
  const judgement = judgementCopy(topic);
  return <section className="tp-topic-v1-section tp-topic-v1-judgement" aria-labelledby="topic-v1-judgement-title"><TopicSectionHeading title="今日判讀" description="依目前已提供的題材資料整理成一段簡短摘要，不延伸推估未提供的內容。" /><div className="tp-topic-v1-judgement-copy"><h3 id="topic-v1-judgement-title">{judgement.title}</h3><p>{judgement.body}</p></div></section>;
}

function TopicKnowledgeSection({ topic }: { topic: TopicDetail }) {
  const [publication, setPublication] = useState<{ slug: string; result: TopicResearchRead | null } | null>(null);
  useEffect(() => {
    let active = true;
    fetchTopicResearch(topic.slug).then((result) => { if (active) setPublication({ slug: topic.slug, result }); });
    return () => { active = false; };
  }, [topic.slug]);
  const current = publication?.slug === topic.slug ? publication.result : null;
  const verified = current?.status === "AVAILABLE" && current.research?.topicId === topic.catalog?.topicId ? current.research : null;
  const knowledge = current?.status === "LEGACY_SCOPE" ? getTopicKnowledge(topic) : null;
  if (verified) return <section className="tp-topic-v1-section tp-topic-v1-knowledge"><details><summary><span>題材介紹</span><span>＋ 查看</span></summary><div className="tp-topic-v1-knowledge-grid"><div className="tp-topic-v1-knowledge-summary"><h3>題材定義</h3>{verified.sections.definition.length ? verified.sections.definition.map((item, i) => <p key={i}>{item}</p>) : <p>尚未提供</p>}</div><div><h3>產業鏈位置</h3>{verified.sections.industryChain.length ? verified.sections.industryChain.map((item, i) => <p key={i}>{item}</p>) : <p>尚未提供</p>}</div></div></details></section>;
  return <section className="tp-topic-v1-section tp-topic-v1-knowledge" aria-labelledby="topic-v1-knowledge-title"><details><summary><span id="topic-v1-knowledge-title">題材介紹</span><span>＋ 查看</span></summary>{knowledge ? <div className="tp-topic-v1-knowledge-grid"><div className="tp-topic-v1-knowledge-summary"><h3>{knowledge.displayName}</h3><p>{knowledge.summary}</p><span className="tp-topic-v1-version">{knowledge.contentVersion}</span></div><div><h3>產業路徑</h3><p>{knowledge.industryPath.join(" ／ ")}</p></div><div><h3>應用場景</h3><ul>{(knowledge.applications ?? []).map((item) => <li key={item}>{item}</li>)}</ul></div><div><h3>觀察重點</h3><ul>{(knowledge.industryWatchPoints ?? []).map((item) => <li key={item}>{item}</li>)}</ul></div><div className="tp-topic-v1-knowledge-scope"><h3>範圍邊界</h3><p>{knowledge.scope?.focus ?? "尚未提供"}</p><p>{knowledge.scope?.distinction ?? "尚未提供"}</p></div></div> : <p className="tp-topic-v1-knowledge-empty">題材介紹尚未提供</p>}</details></section>;
}

function statusValue(topic: TopicDetail, key: string): string {
  return topic.status.find((item) => item.key === key)?.state ?? "尚未提供";
}

function TopicStrengthSection({ topic }: { topic: TopicDetail }) {
  const structure = [["核心參與", "尚未提供"], ["題材廣度", "尚未提供"], ["相關擴散", "尚未提供"], ["集中度變化", "尚未提供"]];
  const availableSignals = [["族群表現", statusValue(topic, "族群表現")], ["領漲核心", statusValue(topic, "領漲核心")], ["動能擴散", statusValue(topic, "動能擴散")]];
  return <section className="tp-topic-v1-section tp-topic-v1-status" aria-labelledby="topic-v1-status-title"><TopicSectionHeading title="今日強度與結構" description="只呈現目前題材資料已提供的證據；未發布的結構面向保留為尚未提供。" /><div className="tp-topic-v1-status-grid"><div className="tp-topic-v1-status-card"><span>自身強度</span><strong>{strengthCopy(topic, "ABSOLUTE")}</strong></div><div className="tp-topic-v1-status-card"><span>相對市場</span><strong>{strengthCopy(topic, "RELATIVE")}</strong></div><div className="tp-topic-v1-status-card"><span>資料日期</span><strong>{dateCopy(topic.dataDate)}</strong></div><div className="tp-topic-v1-status-card"><span>題材廣度</span><strong>{topic.coveragePct == null ? "尚未提供" : `${topic.coveragePct}%`}</strong></div></div><div className="tp-topic-v1-evidence-grid">{structure.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}{availableSignals.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div></section>;
}

function LifecycleSection({ lifecycle }: { lifecycle: TopicLifecycle }) {
  const current = currentStage(lifecycle);
  const candidate = candidateStage(lifecycle);
  const history = lifecycle.history ?? [];
  const lifecycleAvailable = ["AVAILABLE", "FORMAL_AVAILABLE", "SHADOW_AVAILABLE"].includes(lifecycle.dataStatus);
  return <section className="tp-topic-v1-section tp-topic-v1-lifecycle-detail" aria-labelledby="topic-v1-lifecycle-detail-title"><TopicSectionHeading title="題材生命週期" description="階段與天數只使用目前已提供的題材判斷。" />{current ? <div className="tp-topic-v1-current-stage"><div><span>目前階段</span><strong>{current}</strong></div><div><span>進入日期</span><strong>{dateCopy(lifecycle.currentStageEnteredAt)}</strong></div><div><span>階段天數</span><strong>{dayCopy(lifecycle.currentStageTradingDays)}</strong></div><div><span>下一階段</span><strong>{candidate && candidate !== current ? `${candidate} 觀察中` : "尚未提供"}</strong></div></div> : <div className="tp-topic-v1-unavailable-block"><strong>{lifecycleAvailable ? "尚未提供" : "尚未提供正式判斷"}</strong><span>目前沒有可呈現的生命週期階段。</span></div>}<div className="tp-topic-v1-stage-rail" aria-label="生命週期階段">{DETAIL_LIFECYCLE_STAGES.map((stage) => <div className={stage === current ? "is-active" : ""} key={stage}><span>{stage}</span><i /></div>)}</div><div className="tp-topic-v1-lifecycle-history"><h3>階段歷程</h3>{history.length ? history.map((segment, index) => <div className="tp-topic-v1-history-segment" key={`${segment.stage}-${segment.enteredAt ?? index}-${index}`}><span>{lifecycleStageForDetail(segment.stage) ?? "尚未提供"}</span><small>{dateCopy(segment.enteredAt)} → {segment.exitedAt ? dateCopy(segment.exitedAt) : "目前"}</small><b>{dayCopy(segment.tradingDays)}</b></div>) : <p className="tp-topic-v1-muted">階段歷程尚未提供</p>}</div></section>;
}

function pointY(value: number | null): number | null {
  return value == null || !Number.isFinite(value) ? null : 190 - Math.max(0, Math.min(100, value)) * 1.55;
}

function contiguousSegments(points: TopicHistoryPoint[], key: "absoluteScore" | "relativeScore") {
  const segments: string[] = [];
  let current: string[] = [];
  points.forEach((point, index) => {
    const y = pointY(point[key]);
    if (y === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
      return;
    }
    const x = points.length <= 1 ? 56 : 56 + (index / (points.length - 1)) * 640;
    current.push(`${x},${y}`);
    if (index === points.length - 1 && current.length > 1) segments.push(current.join(" "));
  });
  return segments;
}

function HistoryLifecycleRail({ points }: { points: TopicHistoryPoint[] }) {
  return <div className="tp-topic-v1-history-rail" aria-label="歷史階段"><div className="tp-topic-v1-history-rail-track">{points.map((point) => <span key={point.date} title={point.lifecycleStage ?? "階段尚未提供"}>{point.lifecycleStage ? lifecycleStageForDetail(point.lifecycleStage) ?? "尚未提供" : "·"}</span>)}</div><small>生命週期以階段標記呈現，不轉成數值線；缺少資料會保留空白。</small></div>;
}

function HistoryChart({ points }: { points: TopicHistoryPoint[] }) {
  const absolutePoints = points.map((point, index) => ({ point, index, y: pointY(point.absoluteScore) })).filter((item): item is { point: TopicHistoryPoint; index: number; y: number } => item.y !== null);
  const relativePoints = points.map((point, index) => ({ point, index, y: pointY(point.relativeScore) })).filter((item): item is { point: TopicHistoryPoint; index: number; y: number } => item.y !== null);
  const x = (index: number) => points.length <= 1 ? 56 : 56 + (index / (points.length - 1)) * 640;
  return <div className="tp-topic-v1-chart-wrap"><svg className="tp-topic-v1-history-chart" viewBox="0 0 740 230" role="img" aria-label="題材歷史走勢"><line x1="56" y1="35" x2="56" y2="190" /><line x1="56" y1="190" x2="696" y2="190" /><text x="18" y="42">100</text><text x="31" y="116">50</text><text x="38" y="194">0</text>{contiguousSegments(points, "absoluteScore").map((segment) => <polyline className="tp-topic-v1-chart-line absolute" points={segment} key={`absolute-line-${segment}`} />)}{contiguousSegments(points, "relativeScore").map((segment) => <polyline className="tp-topic-v1-chart-line relative" points={segment} key={`relative-line-${segment}`} />)}{absolutePoints.map(({ point, index, y }) => <circle className="tp-topic-v1-chart-point absolute" cx={x(index)} cy={y} r="4" key={`absolute-${point.date}`}><title>自身強度 {dateCopy(point.date)}：{point.absoluteScore}</title></circle>)}{relativePoints.map(({ point, index, y }) => <circle className="tp-topic-v1-chart-point relative" cx={x(index)} cy={y} r="4" key={`relative-${point.date}`}><title>相對市場 {dateCopy(point.date)}：{point.relativeScore}</title></circle>)}{points.filter((point) => point.absoluteScore !== null || point.relativeScore !== null).map((point) => <text x={x(points.indexOf(point))} y="214" textAnchor="middle" key={`date-${point.date}`}>{point.date.slice(5)}</text>)}</svg><HistoryLifecycleRail points={points} /><div className="tp-topic-v1-chart-legend"><span><i className="absolute" />自身強度</span><span><i className="relative" />相對市場</span></div></div>;
}

function HistoricalSection({ slug, source }: { slug: string; source: TopicSource }) {
  const [range, setRange] = useState<20 | 60 | 120>(20);
  const [resource, setResource] = useState<TopicResource<TopicHistoryPoint[]> | null>(null);
  const [loadedRange, setLoadedRange] = useState<20 | 60 | 120 | null>(null);
  useEffect(() => { let active = true; fetchTopicHistory(slug, range).then((next) => { if (active) { setResource(next); setLoadedRange(range); } }); return () => { active = false; }; }, [range, slug]);
  const points = resource?.data ?? [];
  const historyReady = loadedRange === range;
  return <section className="tp-topic-v1-section tp-topic-v1-history" aria-labelledby="topic-v1-history-title"><div className="tp-topic-v1-section-heading"><div><h2 id="topic-v1-history-title">歷史走勢與階段</h2><p>走勢只顯示實際觀測點；缺少的日期保留空白，生命週期另以階段標記呈現。</p></div><div className="tp-topic-v1-range-switch" role="group" aria-label="歷史區間">{([20, 60, 120] as const).map((item) => <button type="button" className={range === item ? "is-active" : ""} onClick={() => setRange(item)} key={item}>{item}日</button>)}</div></div>{source === "synthetic-snapshot" && <div className="tp-topic-v1-unavailable-block"><strong>歷史走勢尚未提供</strong><span>目前資料沒有可用的歷史序列。</span></div>}{source !== "synthetic-snapshot" && historyReady && resource?.source === "unavailable" && <div className="tp-topic-v1-unavailable-block"><strong>歷史走勢尚未提供</strong><span>目前沒有可用的歷史觀測點。</span></div>}{source !== "synthetic-snapshot" && historyReady && resource?.source === "api" && points.length > 0 && <HistoryChart points={points} />}{source !== "synthetic-snapshot" && historyReady && resource?.source === "api" && points.length === 0 && <EmptyState title="歷史觀測點尚未累積" description="沒有資料時不繪製零值，也不把缺口補成連續曲線。" />}</section>;
}

function changeCopy(value: number | null): string {
  return value === null ? "尚未提供" : `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function changeTone(value: number | null): string {
  return value === null ? "unknown" : value > 0 ? "up" : value < 0 ? "down" : "flat";
}

function membershipCopy(value: string): string {
  if (value === "PRIMARY") return "主要題材";
  if (value === "SECONDARY") return "副題材";
  return "尚未提供";
}

function ConstituentsSection({ topic }: { topic: TopicDetail }) {
  return <section className="tp-topic-v1-section tp-topic-v1-constituents" aria-labelledby="topic-v1-members-title"><TopicSectionHeading title={`題材成分 ${topic.constituents.length} 檔`} description="角色沿用題材資料；主要與副題材不等於結構角色。" /><h3 id="topic-v1-members-title" className="tp-topic-v1-members-caption">成分清單</h3>{topic.constituents.length ? <Table><thead><tr><th>股號</th><th>股名</th><th>題材關聯</th><th>結構角色</th><th>今日漲跌幅</th></tr></thead><tbody>{topic.constituents.map((member) => <tr key={member.code}><td><Link href={`/stocks/${member.code}`}>{member.code}</Link></td><td><Link href={`/stocks/${member.code}`}>{member.name}</Link></td><td>{membershipCopy(member.relationType)}</td><td><RoleChip>{member.role ?? "尚未提供"}</RoleChip></td><td><span className={`tp-topic-v1-change--${changeTone(member.changePct)}`}>{changeCopy(member.changePct)}</span></td></tr>)}</tbody></Table> : <EmptyState title="題材成分尚未提供" description="目前沒有可呈現的成分資料。" />}</section>;
}

export default function TopicDetailPage({ slug }: { slug: string }) {
  const [resource, setResource] = useState<TopicResource<TopicDetail> | null>(null);
  const { isFavorite, toggle: toggleTopicFavorite } = useTopicFavoritesState();
  useEffect(() => { let active = true; fetchTopic(slug).then((next) => { if (active) setResource(next); }); return () => { active = false; }; }, [slug]);
  const topic = resource?.data;
  const source = resource?.source ?? "unavailable";
  return <AppShell currentPath="/topics">
    <PageContainer className="tp-topic-page tp-topic-v1-page" title={topic?.name ?? slug} hideHeader>
      <div className="tp-topic-v1-detail-page">
        {!resource && <Card className="tp-topic-data-card"><DataState state="STALE" /><EmptyState title="正在載入題材資料" description="正在準備題材研究頁面。" /></Card>}
        {resource?.source === "unavailable" && <Card className="tp-topic-data-card"><DataState state="UNAVAILABLE" /><EmptyState title="題材資料目前無法取得" description="請稍後再試。" /></Card>}
        {topic && <>
          <Hero topic={topic} favorite={isFavorite(slug)} onToggle={() => toggleTopicFavorite(slug, { displayLabel: topic.name })} />
          {topic.kind === "PARENT"
            ? <div className="tp-topic-v1-detail-content"><TodayJudgementSection topic={topic} /><TopicKnowledgeSection topic={topic} /></div>
            : <div className="tp-topic-v1-detail-content"><TodayJudgementSection topic={topic} /><TopicKnowledgeSection topic={topic} /><TopicStrengthSection topic={topic} />{topic.lifecycle && <LifecycleSection lifecycle={topic.lifecycle} />}<HistoricalSection slug={slug} source={source} /><ConstituentsSection topic={topic} /></div>}
        </>}
      </div>
    </PageContainer>
  </AppShell>;
}
