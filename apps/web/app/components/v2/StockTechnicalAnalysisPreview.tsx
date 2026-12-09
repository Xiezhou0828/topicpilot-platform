"use client";

import { useMemo, useState } from "react";

type TechnicalPeriod = "DAY" | "WEEK" | "MONTH" | "60M";

type TechnicalPreviewTopic = {
  name: string;
  href: string | null;
};

type Candle = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

type TechnicalAnalysisPreviewProps = {
  symbol: string;
  companyName: string;
  topics: TechnicalPreviewTopic[];
  technicalStatus: string;
  onOpenResearch: () => void;
  onOpenTopics: () => void;
};

const PERIODS: Array<{ id: TechnicalPeriod; label: string }> = [
  { id: "DAY", label: "日K" },
  { id: "WEEK", label: "周K" },
  { id: "MONTH", label: "月K" },
  { id: "60M", label: "60分K" },
];

const PERIOD_CONFIG: Record<TechnicalPeriod, { step: number; wave: number; drift: number }> = {
  DAY: { step: 1, wave: 1.1, drift: 0.23 },
  WEEK: { step: 5, wave: 2.5, drift: 0.62 },
  MONTH: { step: 22, wave: 4.2, drift: 1.08 },
  "60M": { step: 0.25, wave: 0.7, drift: 0.06 },
};

function buildPreviewSeries(period: TechnicalPeriod): Candle[] {
  const config = PERIOD_CONFIG[period];
  const anchor = period === "60M" ? 298 : 274;
  return Array.from({ length: 64 }, (_, index) => {
    const wave = Math.sin(index * 0.43) * config.wave + Math.cos(index * 0.17) * config.wave * 0.45;
    const drift = index * config.drift;
    const close = anchor + drift + wave;
    const previousClose = index === 0 ? close - 0.8 : anchor + (index - 1) * config.drift + Math.sin((index - 1) * 0.43) * config.wave + Math.cos((index - 1) * 0.17) * config.wave * 0.45;
    const open = previousClose + Math.sin(index * 0.91) * 0.9;
    const high = Math.max(open, close) + 1.4 + Math.abs(Math.cos(index * 0.31)) * 1.2;
    const low = Math.min(open, close) - 1.2 - Math.abs(Math.sin(index * 0.29)) * 1.1;
    const volume = 680 + Math.abs(Math.sin(index * 0.39)) * 380 + (index % 9 === 0 ? 330 : 0);
    return {
      date: `2026-${String(Math.min(12, Math.floor(index / 6) + 8)).padStart(2, "0")}-${String((index % 26) + 1).padStart(2, "0")}`,
      open,
      high,
      low,
      close,
      volume,
    };
  });
}

function movingAverage(values: number[], window: number): Array<number | null> {
  return values.map((_, index) => {
    if (index < window - 1) return null;
    const slice = values.slice(index - window + 1, index + 1);
    return slice.reduce((sum, value) => sum + value, 0) / slice.length;
  });
}

function formatPrice(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

function linePath(values: Array<number | null>, x: (index: number) => number, y: (value: number) => number): string {
  return values.reduce((path, value, index) => {
    if (value === null) return path;
    const command = path ? "L" : "M";
    return `${path}${command}${x(index).toFixed(2)},${y(value).toFixed(2)} `;
  }, "").trim();
}

export function StockTechnicalAnalysisPreview({
  symbol,
  companyName,
  topics,
  technicalStatus,
  onOpenResearch,
  onOpenTopics,
}: TechnicalAnalysisPreviewProps) {
  const [period, setPeriod] = useState<TechnicalPeriod>("DAY");
  const candles = useMemo(() => buildPreviewSeries(period), [period]);
  const closes = candles.map((item) => item.close);
  const ma5 = movingAverage(closes, 5);
  const ma10 = movingAverage(closes, 10);
  const ma20 = movingAverage(closes, 20);
  const ma60 = movingAverage(closes, 60);
  const current = candles[candles.length - 1];
  const currentMa20 = ma20[ma20.length - 1];
  const deviation = currentMa20 === null ? null : ((current.close - currentMa20) / currentMa20) * 100;
  const highest = Math.max(...candles.map((item) => item.high));
  const lowest = Math.min(...candles.map((item) => item.low));
  const maxVolume = Math.max(...candles.map((item) => item.volume));
  const chart = { width: 760, height: 430, left: 40, right: 18, top: 30, priceBottom: 286, volumeTop: 330, volumeBottom: 404 };
  const x = (index: number) => chart.left + (index * (chart.width - chart.left - chart.right)) / (candles.length - 1);
  const priceMin = lowest - (highest - lowest) * 0.08;
  const priceMax = highest + (highest - lowest) * 0.08;
  const y = (value: number) => chart.priceBottom - ((value - priceMin) / (priceMax - priceMin)) * (chart.priceBottom - chart.top);
  const volumeY = (value: number) => chart.volumeBottom - (value / maxVolume) * (chart.volumeBottom - chart.volumeTop);
  const topicName = topics[0]?.name ?? "正式題材資料待接入";
  const deviationText = deviation === null ? "月線乖離率待接入" : `${deviation >= 0 ? "+" : ""}${deviation.toFixed(1)}%`;
  const swingText = deviation !== null && Math.abs(deviation) < 5 ? "接近月線，偏向拉回觀察區" : "與月線仍有距離，暫不追價";

  return <section className="tp-technical-preview" aria-label={`${companyName} 技術分析預覽`} data-symbol={symbol}>
    <div className="tp-technical-preview-toolbar">
      <div>
        <h2>技術分析</h2>
        <p>價格、量能與波段判讀</p>
      </div>
      <div className="tp-technical-preview-periods" role="tablist" aria-label="技術分析週期">
        {PERIODS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={period === item.id} className={period === item.id ? "is-active" : ""} onClick={() => setPeriod(item.id)}>{item.label}</button>)}
      </div>
    </div>

    <div className="tp-technical-preview-status"><span>預覽示意</span><strong>非正式行情資料</strong><small>正式技術序列接入後，將由同一資料介面替換；目前狀態：{technicalStatus}</small></div>

    <div className="tp-technical-preview-grid">
      <div className="tp-technical-preview-chart-column">
        <div className="tp-technical-preview-chart-heading">
          <div><h3>{companyName} 價格與均線</h3><div className="tp-technical-preview-legend"><span className="is-ma5">MA5 {formatPrice(ma5[ma5.length - 1])}</span><span className="is-ma10">MA10 {formatPrice(ma10[ma10.length - 1])}</span><span className="is-ma20">MA20 {formatPrice(currentMa20)}</span><span className="is-ma60">MA60 {formatPrice(ma60[ma60.length - 1])}</span></div></div>
          <small>{candles[0].date} — {current.date}</small>
        </div>
        <svg className="tp-technical-preview-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`${companyName} ${PERIODS.find((item) => item.id === period)?.label} K 線與成交量預覽`}>
          <line className="tp-technical-preview-gridline" x1={chart.left} x2={chart.width - chart.right} y1={y(highest)} y2={y(highest)} />
          <line className="tp-technical-preview-gridline" x1={chart.left} x2={chart.width - chart.right} y1={y(lowest)} y2={y(lowest)} />
          <text className="tp-technical-preview-axis-label" x={chart.left + 5} y={Math.max(chart.top + 12, y(highest) - 6)}>最高價壓力 {formatPrice(highest)}</text>
          <text className="tp-technical-preview-axis-label" x={chart.left + 5} y={Math.min(chart.priceBottom - 5, y(lowest) + 15)}>最低價支撐 {formatPrice(lowest)}</text>
          <line className="tp-technical-preview-volume-divider" x1={chart.left} x2={chart.width - chart.right} y1={chart.volumeTop - 12} y2={chart.volumeTop - 12} />
          {candles.map((item, index) => {
            const isUp = item.close >= item.open;
            const candleWidth = Math.max(3.8, ((chart.width - chart.left - chart.right) / candles.length) * 0.58);
            const bodyTop = y(Math.max(item.open, item.close));
            const bodyHeight = Math.max(1.5, Math.abs(y(item.open) - y(item.close)));
            const volumeHeight = chart.volumeBottom - volumeY(item.volume);
            return <g key={`${item.date}-${index}`} className={isUp ? "is-up" : "is-down"}>
              <line className="tp-technical-preview-candle-wick" x1={x(index)} x2={x(index)} y1={y(item.high)} y2={y(item.low)} />
              <rect className="tp-technical-preview-candle-body" x={x(index) - candleWidth / 2} y={bodyTop} width={candleWidth} height={bodyHeight} />
              <rect className="tp-technical-preview-volume-bar" x={x(index) - candleWidth / 2} y={volumeY(item.volume)} width={candleWidth} height={volumeHeight} />
            </g>;
          })}
          <path className="tp-technical-preview-ma5" d={linePath(ma5, x, y)} />
          <path className="tp-technical-preview-ma10" d={linePath(ma10, x, y)} />
          <path className="tp-technical-preview-ma20" d={linePath(ma20, x, y)} />
          <path className="tp-technical-preview-ma60" d={linePath(ma60, x, y)} />
          <text className="tp-technical-preview-volume-label" x={chart.left + 5} y={chart.volumeTop + 4}>成交量</text>
        </svg>
      </div>

      <aside className="tp-technical-preview-insights">
        <section className="tp-technical-preview-insight-block">
          <div className="tp-technical-preview-section-heading"><h3>擺盪指標與波段進出場濾網</h3><span>預覽轉譯</span></div>
          <ul>
            <li><strong>擺盪指標狀態</strong><p>示意為 KD 於 50 軸上方整理，短線動能偏強但尚未確認二次突破。</p></li>
            <li><strong>均線乖離率位置</strong><p>目前與 MA20 約 {deviationText}，{swingText}。</p></li>
            <li><strong>波動率與當沖率</strong><p>波動率先以價格序列評估；當沖率尚未接入，暫不做短線雜訊判斷。</p></li>
          </ul>
        </section>
        <section className="tp-technical-preview-insight-block tp-technical-preview-resonance">
          <div className="tp-technical-preview-section-heading"><h3>題材共鳴度驗證器</h3><span>跨分頁聯動</span></div>
          <p><b>技術面驗證：</b>目前顯示為預覽量價型態，待正式序列確認後，將與「{topicName}」及公司營收事實交叉驗證，避免把短線波動誤判為題材行情。</p>
          <div className="tp-technical-preview-links"><button type="button" onClick={onOpenResearch}>查看公司研究 →</button><button type="button" onClick={onOpenTopics}>查看題材關聯 →</button></div>
        </section>
      </aside>
    </div>
  </section>;
}
