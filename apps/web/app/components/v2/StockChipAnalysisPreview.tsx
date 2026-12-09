"use client";

import { useMemo } from "react";

type ChipPreviewTopic = {
  name: string;
  href: string | null;
};

type ChipPoint = {
  label: string;
  majorHolder: number;
  retailHolder: number;
  shareholderCount: number;
};

type StockChipAnalysisPreviewProps = {
  symbol: string;
  companyName: string;
  topics: ChipPreviewTopic[];
  chipStatus: string;
  onOpenResearch: () => void;
  onOpenTopics: () => void;
};

function buildChipPreviewSeries(): ChipPoint[] {
  return Array.from({ length: 14 }, (_, index) => ({
    label: `W${index + 1}`,
    majorHolder: 30.2 + index * 0.27 + Math.sin(index * 0.66) * 0.32,
    retailHolder: 57.8 - index * 0.23 - Math.cos(index * 0.51) * 0.28,
    shareholderCount: 182400 - index * 1850 + Math.round(Math.sin(index * 0.7) * 1200),
  }));
}

function linePath(values: number[], x: (index: number) => number, y: (value: number) => number): string {
  return values.reduce((path, value, index) => `${path}${index === 0 ? "M" : "L"}${x(index).toFixed(2)},${y(value).toFixed(2)} `, "").trim();
}

export function StockChipAnalysisPreview({
  symbol,
  companyName,
  topics,
  chipStatus,
  onOpenResearch,
  onOpenTopics,
}: StockChipAnalysisPreviewProps) {
  const points = useMemo(() => buildChipPreviewSeries(), []);
  const latest = points[points.length - 1];
  const first = points[0];
  const majorChange = latest.majorHolder - first.majorHolder;
  const shareholderChange = latest.shareholderCount - first.shareholderCount;
  const topicName = topics[0]?.name ?? "正式題材資料待接入";
  const chart = { width: 700, height: 320, left: 42, right: 18, top: 26, bottom: 260 };
  const x = (index: number) => chart.left + (index * (chart.width - chart.left - chart.right)) / (points.length - 1);
  const y = (value: number) => chart.bottom - ((value - 25) / 40) * (chart.bottom - chart.top);

  return <section className="tp-chip-preview" aria-label={`${companyName} 籌碼面預覽`} data-symbol={symbol}>
    <div className="tp-chip-preview-toolbar">
      <div><h2>籌碼面</h2><p>大戶、法人與波段資金方向</p></div>
      <span className="tp-chip-preview-mode">抓大局 · 捨分點</span>
    </div>
    <div className="tp-chip-preview-status"><span>預覽示意</span><strong>非正式籌碼資料</strong><small>正式大戶、法人與信用序列接入後，將由同一資料介面替換；目前狀態：{chipStatus}</small></div>

    <div className="tp-chip-preview-grid">
      <div className="tp-chip-preview-structure">
        <div className="tp-chip-preview-chart-heading"><div><h3>大戶與散戶持股結構</h3><div className="tp-chip-preview-legend"><span className="is-major">千張大戶</span><span className="is-retail">散戶趨向</span></div></div><small>近 14 週示意</small></div>
        <svg className="tp-chip-preview-chart" viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label={`${companyName} 大戶與散戶持股結構預覽`}>
          {[30, 40, 50, 60].map((tick) => <g key={tick}><line className="tp-chip-preview-gridline" x1={chart.left} x2={chart.width - chart.right} y1={y(tick)} y2={y(tick)} /><text className="tp-chip-preview-axis-label" x={chart.left - 8} y={y(tick) + 4} textAnchor="end">{tick}%</text></g>)}
          <path className="tp-chip-preview-major-line" d={linePath(points.map((point) => point.majorHolder), x, y)} />
          <path className="tp-chip-preview-retail-line" d={linePath(points.map((point) => point.retailHolder), x, y)} />
          {points.map((point, index) => <text className="tp-chip-preview-x-label" key={point.label} x={x(index)} y={chart.bottom + 22} textAnchor="middle">{point.label}</text>)}
          <circle className="tp-chip-preview-major-point" cx={x(points.length - 1)} cy={y(latest.majorHolder)} r="4" />
          <circle className="tp-chip-preview-retail-point" cx={x(points.length - 1)} cy={y(latest.retailHolder)} r="4" />
        </svg>
        <div className="tp-chip-preview-structure-summary">
          <div><strong>● 千張大戶持股比率</strong><p>示意為近 3～4 週微幅增持，籌碼向大資金集中（{majorChange >= 0 ? "+" : ""}{majorChange.toFixed(1)} 個百分點）。</p></div>
          <div><strong>● 股東總人數與散戶趨向</strong><p>示意為股東人數下降約 {Math.abs(shareholderChange).toLocaleString("zh-TW")} 人，浮額逐步沉澱。</p></div>
        </div>
      </div>

      <aside className="tp-chip-preview-insights">
        <section className="tp-chip-preview-insight-block">
          <div className="tp-chip-preview-section-heading"><h3>三大法人與信用籌碼質化轉譯</h3><span>波段濾網</span></div>
          <ul>
            <li><strong>● 三大法人波段動態</strong><p>資料接入後，將聚焦近兩週外資與投信的合計方向，不呈現單日分點雜訊。</p></li>
            <li><strong>● 信用籌碼與融資餘額</strong><p>融資餘額尚未接入，暫不推論散戶槓桿或籌碼是否乾淨。</p></li>
            <li><strong>● 當沖率與波動過濾</strong><p>當沖率尚未接入，暫不替波段策略判定極短線投機干擾。</p></li>
          </ul>
        </section>
        <section className="tp-chip-preview-insight-block tp-chip-preview-resonance">
          <div className="tp-chip-preview-section-heading"><h3>籌碼含金量驗證器</h3><span>跨分頁聯動</span></div>
          <p><b>籌碼面驗證：</b>目前僅展示大戶／散戶結構的預覽型態；待法人與信用序列確認後，將與「{topicName}」及公司研究的獲利引擎交叉驗證。</p>
          <div className="tp-chip-preview-links"><button type="button" onClick={onOpenResearch}>查看公司研究 →</button><button type="button" onClick={onOpenTopics}>查看題材關聯 →</button></div>
        </section>
      </aside>
    </div>
  </section>;
}
