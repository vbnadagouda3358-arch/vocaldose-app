import { describe, expect, it } from "vitest";
import {
  computeRollingBaseline,
  flagUnusualDay,
  projectTimeToLimitSec,
  type DailyNumericSummary,
} from "../src/core/baseline/baseline";

describe("personal rolling baseline and projection", () => {
  it("computes EWMA/std, flags unusual z-score days, and projects limit ETA", () => {
    const history: DailyNumericSummary[] = [
      { date: "2026-11-28", dtSec: 1000, pvPct: 20, dcCycles: 150000, meanF0Hz: 150, relativeLevelProxyMeanDb: -25, longestContinuousVoicingSec: 15, restGapsCount: 10, excludedEventsTotal: 1 },
      { date: "2026-11-29", dtSec: 1050, pvPct: 21, dcCycles: 155000, meanF0Hz: 150, relativeLevelProxyMeanDb: -25, longestContinuousVoicingSec: 16, restGapsCount: 10, excludedEventsTotal: 0 },
      { date: "2026-11-30", dtSec: 980, pvPct: 19, dcCycles: 148000, meanF0Hz: 150, relativeLevelProxyMeanDb: -25, longestContinuousVoicingSec: 14, restGapsCount: 11, excludedEventsTotal: 2 },
    ];
    const base = computeRollingBaseline(history);
    const spike: DailyNumericSummary = {
      ...history[0],
      date: "2026-12-01",
      dtSec: 2500,
    };
    const flags = flagUnusualDay(spike, base, 2.0);
    expect(flags.some((f) => f.metric === "Dt")).toBe(true);
    expect(projectTimeToLimitSec(600, 1200, 1200)).toBeCloseTo(1200, 1);
  });
});
