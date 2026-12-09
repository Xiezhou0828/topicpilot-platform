"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, DataState, EmptyState, Freshness, PageContainer, Table, AppShell } from "./V2Foundation";
import {
  fetchMarketRankings,
  type MarketRankingCategory,
  type MarketRankingItem,
  type MarketRankingResource,
  type MarketRankingScope,
  type VolumeRatioBasis,
} from "../../lib/rankings-api";

const categories: Array<{ value: MarketRankingCategory; label: string }> = [
  { value: "GAINERS", label: "漲幅排行" },
  { value: "LOSERS", label: "跌幅排行" },
  { value: "VOLUME", label: "成交量排行" },
  { value: "VALUE", label: "成交金額排行" },
  { value: "AMPLITUDE", label: "振幅排行" },
  { value: "TURNOVER_RATE", label: "週轉率排行" },
  { value: "VOLUME_RATIO", label: "量比排行" },
];

const scopes: Array<{ value: MarketRankingScope; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "TPE", label: "上市" },
  { value: "TWO", label: "上櫃" },
];

const ratioBases: Array<{ value: VolumeRatioBasis; label: string }> = [
  { value: "PREVIOUS", label: "昨量" },
  { value: "FIVE", label: "5日均量" },
  { value: "TWENTY", label: "20日均量" },
];

const pageSize = 100;

function number(value: number | null, digits = 2): string {
  return value === null ? "—" : value.toLocaleString("zh-TW", { maximumFractionDigits: digits });
}

function percentage(value: number | null): string {
  return value === null ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function signed(value: number | null): string {
  return value === null ? "—" : `${value >= 0 ? "+" : ""}${number(value)}`;
}

function ratio(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(2)}x`;
}

function changeTone(value: number | null): "tp-rankings-up" | "tp-rankings-down" | "tp-rankings-flat" {
  if (value === null || value === 0) return "tp-rankings-flat";
  return value > 0 ? "tp-rankings-up" : "tp-rankings-down";
}

function volumeUnit(item: MarketRankingItem): string {
  if (item.volumeUnit === "SHARE") return "股";
  if (item.volumeUnit === "LOT") return "張";
  return item.volumeUnit ?? "";
}

function displayVolume(item: MarketRankingItem): string {
  const value = number(item.volume, 0);
  const unit = volumeUnit(item);
  return unit && value !== "—" ? `${value} ${unit}` : value;
}

function displayValue(item: MarketRankingItem): string {
  if (item.tradingValue === null) return "—";
  const currency = item.tradingValueCurrency === "TWD" ? "NT$" : item.tradingValueCurrency ?? "";
  if (item.tradingValue >= 100_000_000) return `${currency}${number(item.tradingValue / 100_000_000)} 億`;
  if (item.tradingValue >= 10_000) return `${currency}${number(item.tradingValue / 10_000)} 萬`;
  return `${currency}${number(item.tradingValue, 0)}`;
}

function updatedAt(value: string | null): string {
  return value ? value.replace("T", " ").replace("Z", "").slice(0, 19) : "—";
}

function marketLabel(item: MarketRankingItem): string {
  return item.market === "TWO" ? "上櫃" : item.market === "TPE" ? "上市" : item.marketName ?? item.market;
}

function RankingTable({ items, category }: { items: MarketRankingItem[]; category: MarketRankingCategory }) {
  return <Table>
    <caption className="tp-sr-only">{categories.find((entry) => entry.value === category)?.label ?? "今日排行"}</caption>
    <thead><tr>
      <th>排名</th><th>股票</th><th>市場</th><th className="tp-rankings-num">收盤</th><th className="tp-rankings-num">漲跌</th><th className="tp-rankings-num">漲跌幅</th><th className="tp-rankings-num">高 / 低</th>
      <th className="tp-rankings-num">振幅</th><th className="tp-rankings-num">成交量</th><th className="tp-rankings-num">成交金額 (億)</th><th className="tp-rankings-num">週轉率</th><th className="tp-rankings-num">量比 昨量 / 5日 / 20日</th>
    </tr></thead>
    <tbody>{items.map((item) => <tr key={`${item.market}-${item.code}`}>
      <td className="tp-rankings-rank">{item.rank}</td>
      <td><Link className="tp-rankings-stock" href={`/stocks/${encodeURIComponent(item.code)}`}><strong>{item.code}</strong><span>{item.name ?? "—"}</span></Link></td>
      <td><span className={`tp-market-badge tp-market-${item.market.toLowerCase()}`}>{marketLabel(item)}</span></td>
      <td className="tp-rankings-num">{number(item.close)}</td>
      <td className={`tp-rankings-num ${changeTone(item.change)}`}>{signed(item.change)}</td>
      <td className={`tp-rankings-num ${changeTone(item.changePct)}`}>{percentage(item.changePct)}</td>
      <td className="tp-rankings-num">{number(item.high)} / {number(item.low)}</td>
      <td className="tp-rankings-num">{percentage(item.amplitude)}</td>
      <td className="tp-rankings-num">{displayVolume(item)}</td>
      <td className="tp-rankings-num">{displayValue(item)}</td>
      <td className="tp-rankings-num">{item.turnoverRate === null ? "—" : percentage(item.turnoverRate)}</td>
      <td className="tp-rankings-num">{`${ratio(item.volumeRatioPrevious)} / ${ratio(item.volumeRatio5)} / ${ratio(item.volumeRatio20)}`}</td>
    </tr>)}</tbody>
  </Table>;
}

export default function MarketRankingsPage() {
  const [market, setMarket] = useState<MarketRankingScope>("ALL");
  const [category, setCategory] = useState<MarketRankingCategory>("GAINERS");
  const [volumeRatioBasis, setVolumeRatioBasis] = useState<VolumeRatioBasis>("PREVIOUS");
  const [resource, setResource] = useState<MarketRankingResource | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchMarketRankings({
      market,
      category,
      volumeRatioBasis,
      limit: pageSize,
      offset: 0,
    }, { signal: controller.signal }).then(setResource);
    return () => controller.abort();
  }, [category, market, volumeRatioBasis]);

  const data = resource?.source === "api" ? resource.data : null;
  const loading = resource === null;
  const unavailable = !loading && (resource?.source === "unavailable" || data?.dataStatus === "UNAVAILABLE");

  return <AppShell currentPath="/rankings">
    <PageContainer className="tp-rankings-page" title="" hideHeader>
      <div className="tp-rankings-toolbar">
        <div className="tp-rankings-control-group tp-rankings-market-group"><span>市場</span><div className="tp-rankings-control-row">{scopes.map((option) => <button key={option.value} type="button" className={market === option.value ? "is-active" : ""} aria-pressed={market === option.value} onClick={() => setMarket(option.value)}>{option.label}</button>)}</div></div>
        <div className="tp-rankings-control-group tp-rankings-category-group"><span>排行分類</span><div className="tp-rankings-control-row tp-rankings-category-row">{categories.map((option) => <button key={option.value} type="button" className={category === option.value ? "is-active" : ""} aria-pressed={category === option.value} onClick={() => setCategory(option.value)}>{option.label}</button>)}</div>{category === "VOLUME_RATIO" && <div className="tp-rankings-basis-row"><span>基準</span>{ratioBases.map((option) => <button key={option.value} type="button" className={volumeRatioBasis === option.value ? "is-active" : ""} aria-pressed={volumeRatioBasis === option.value} onClick={() => setVolumeRatioBasis(option.value)}>{option.label}</button>)}</div>}</div>
        <div className="tp-rankings-status"><Freshness state="盤後更新" asOf={data?.asOfDate ? `截至 ${data.asOfDate}` : "等待已完成交易日"} />{data?.updatedAt && <span className="tp-rankings-updated">更新 {updatedAt(data.updatedAt)}</span>}<DataState state={loading ? "STALE" : unavailable ? "UNAVAILABLE" : "AVAILABLE"} /></div>
      </div>

      {loading && <Card><EmptyState title="正在載入今日排行" description="讀取正式 FastAPI EOD read model。" /></Card>}
      {!loading && unavailable && <Card className="tp-rankings-state"><DataState state="UNAVAILABLE" /><EmptyState title={data?.availabilityReason ?? "正式排行資料暫不可用"} description={resource?.error ?? "請確認正式 API 與最新已完成交易日資料。"} /></Card>}
      {!loading && !unavailable && data?.dataStatus === "EMPTY" && <Card><EmptyState title="目前沒有可參與此排行的資料" description={data.availabilityReason ?? "目前沒有符合條件的已完成交易日資料。"} /></Card>}
      {!loading && !unavailable && data?.dataStatus === "AVAILABLE" && <>
        <Card className="tp-rankings-table-card"><RankingTable items={data.items} category={category} /></Card>
        <div className="tp-rankings-footer"><span>共 {data.items.length.toLocaleString("zh-TW")} 檔</span></div>
      </>}
    </PageContainer>
  </AppShell>;
}
