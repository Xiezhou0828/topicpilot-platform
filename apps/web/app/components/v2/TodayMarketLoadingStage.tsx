import type { CSSProperties } from "react";
import "./today-market-loading-stage.css";

type LoadingStageProps = {
  title?: string;
  captions?: readonly string[];
  ariaLabel?: string;
};

const DEFAULT_CAPTIONS = ["接收今日盤後資料…", "整理市場概況…", "準備今日題材資料…"];

export default function TodayMarketLoadingStage({
  title = "正在載入今日市場",
  captions = DEFAULT_CAPTIONS,
  ariaLabel,
}: LoadingStageProps) {
  const visibleCaptions = captions.length ? captions : DEFAULT_CAPTIONS;

  return <section className="tp-market-loading-stage" role="status" aria-label={ariaLabel ?? title}>
    <div className="tp-market-stage-picture" aria-hidden="true">
      <svg className="tp-market-stage-plane" viewBox="0 0 32 32" width="36" height="36" fill="none">
        <path d="M3 13.5 29 3l-6 25-7.1-9.7L3 13.5Z" fill="currentColor" />
        <path d="m15.9 18.3 9.2-10.5-13 8.8" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="tp-market-stage-candles">
        {[14, 23, 17, 31, 25].map((height, index) => <i key={index} style={{ "--tp-candle-height": height + "px", "--tp-candle-delay": (index * 0.13) + "s" } as CSSProperties} />)}
      </div>
    </div>
    <p className="tp-market-stage-title" aria-hidden="true">{title}</p>
    <p className="tp-market-stage-caption" aria-hidden="true">
      {visibleCaptions.map((caption, index) => <span key={index} style={{ "--tp-caption-delay": (index * 2.5) + "s" } as CSSProperties}>{caption}</span>)}
    </p>
  </section>;
}