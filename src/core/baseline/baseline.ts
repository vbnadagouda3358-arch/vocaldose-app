/**
 * Personal rolling baseline (EWMA + std) and explainable projection.
 * No LLM, no clinical claims.
 */

export interface DailyNumericSummary {
  date: string; // YYYY-MM-DD
  dtSec: number;
  pvPct: number;
  dcCycles: number;
  meanF0Hz: number;
  relativeLevelProxyMeanDb: number;
  longestContinuousVoicingSec: number;
  restGapsCount: number;
  excludedEventsTotal: number;
  fatigueRating?: number; // 1-5 self-reported, exploratory
}

export interface BaselineStats {
  ewmaDt: number;
  stdDt: number;
  ewmaDc: number;
  stdDc: number;
  ewmaPv: number;
  stdPv: number;
  daysCount: number;
}

export interface AnomalyFlag {
  metric: "Dt" | "Dc" | "Pv";
  zScore: number;
  reason: string;
}

export function computeRollingBaseline(
  history: DailyNumericSummary[],
  alpha = 0.3
): BaselineStats {
  if (history.length === 0) {
    return { ewmaDt: 0, stdDt: 0, ewmaDc: 0, stdDc: 0, ewmaPv: 0, stdPv: 0, daysCount: 0 };
  }
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  let ewmaDt = sorted[0].dtSec;
  let ewmaDc = sorted[0].dcCycles;
  let ewmaPv = sorted[0].pvPct;

  for (let i = 1; i < sorted.length; i++) {
    ewmaDt = alpha * sorted[i].dtSec + (1 - alpha) * ewmaDt;
    ewmaDc = alpha * sorted[i].dcCycles + (1 - alpha) * ewmaDc;
    ewmaPv = alpha * sorted[i].pvPct + (1 - alpha) * ewmaPv;
  }

  const std = (vals: number[], mean: number): number => {
    if (vals.length < 2) return 0;
    const v = vals.reduce((acc, x) => acc + (x - mean) ** 2, 0) / (vals.length - 1);
    return Math.sqrt(v);
  };

  return {
    ewmaDt,
    stdDt: std(sorted.map((d) => d.dtSec), ewmaDt),
    ewmaDc,
    stdDc: std(sorted.map((d) => d.dcCycles), ewmaDc),
    ewmaPv,
    stdPv: std(sorted.map((d) => d.pvPct), ewmaPv),
    daysCount: sorted.length,
  };
}

export function flagUnusualDay(
  today: DailyNumericSummary,
  baseline: BaselineStats,
  zThreshold = 2.0
): AnomalyFlag[] {
  if (baseline.daysCount < 3) return [];
  const flags: AnomalyFlag[] = [];

  const check = (
    metric: "Dt" | "Dc" | "Pv",
    val: number,
    ewma: number,
    sd: number,
    unit: string
  ) => {
    if (sd <= 1e-6) return;
    const z = (val - ewma) / sd;
    if (Math.abs(z) >= zThreshold) {
      const dir = z > 0 ? "higher" : "lower";
      flags.push({
        metric,
        zScore: z,
        reason: `${metric} (${val.toFixed(1)}${unit}) is ${Math.abs(z).toFixed(1)} SD ${dir} than your rolling baseline (${ewma.toFixed(1)}${unit}).`,
      });
    }
  };

  check("Dt", today.dtSec, baseline.ewmaDt, baseline.stdDt, "s");
  check("Dc", today.dcCycles, baseline.ewmaDc, baseline.stdDc, " cycles");
  check("Pv", today.pvPct, baseline.ewmaPv, baseline.stdPv, "%");
  return flags;
}

export function projectTimeToLimitSec(
  currentValue: number,
  limitValue: number,
  elapsedSessionSec: number
): number | null {
  if (limitValue <= 0 || elapsedSessionSec < 10 || currentValue <= 0) return null;
  if (currentValue >= limitValue) return 0;
  const ratePerSec = currentValue / elapsedSessionSec;
  if (ratePerSec <= 1e-9) return null;
  return (limitValue - currentValue) / ratePerSec;
}
