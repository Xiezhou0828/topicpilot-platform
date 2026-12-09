export function formatVolumeLots(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  const lots = value / 1000;
  if (!Number.isFinite(lots)) return "—";
  const maximumFractionDigits = Number.isInteger(value) ? 3 : 6;
  return `${lots.toLocaleString("zh-TW", { maximumFractionDigits })} 張`;
}

export function calculateDailyAmplitude(high, low, comparisonReference) {
  if (![high, low, comparisonReference].every((value) => typeof value === "number" && Number.isFinite(value))) return null;
  if (high < 0 || low < 0 || high < low || comparisonReference <= 0) return null;
  const amplitude = ((high - low) / comparisonReference) * 100;
  return Number.isFinite(amplitude) && amplitude >= 0 ? amplitude : null;
}

export function formatAmplitude(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? `${value.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    : "—";
}
