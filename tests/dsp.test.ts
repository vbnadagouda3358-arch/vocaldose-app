/**
 * UNIT TESTS ONLY using synthetic signals.
 * Synthetic signals are used solely to verify DSP math and are NEVER
 * presented as experimental accuracy results.
 */
import { describe, expect, it } from "vitest";
import { StreamingVocalDoseProcessor } from "../src/core/dsp/pipeline";
import { yinFrame } from "../src/core/dsp/yin";
import { SoundEventClassifier } from "../src/core/ml/classifier";

function syntheticHarmonic(f0: number, sr: number, len: number, amp = 0.25): Float32Array {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    out[i] = amp * (0.6 * Math.sin(2 * Math.PI * f0 * t) + 0.3 * Math.sin(4 * Math.PI * f0 * t));
  }
  return out;
}

describe("core/dsp unit tests (synthetic signals only)", () => {
  it("estimates F0 accurately on synthetic harmonic frames", () => {
    for (const f0 of [110, 185, 290]) {
      const frame = syntheticHarmonic(f0, 16000, 400);
      const res = yinFrame(frame, 16000, 70, 400, 0.15);
      expect(Math.abs(res.f0Hz - f0)).toBeLessThan(1.5);
      expect(res.confidence).toBeGreaterThan(0.95);
    }
  });

  it("accumulates Dt, Pv, Dc and rejects bursts shorter than minDurationFrames", () => {
    const proc = new StreamingVocalDoseProcessor({ minDurationFrames: 3 });
    const silent = new Float32Array(400);
    const tone = syntheticHarmonic(200, 16000, 400);

    // 10 silent frames
    for (let i = 0; i < 10; i++) proc.processFrame(silent);
    // 2 voiced frames (< 3) -> must be rejected
    proc.processFrame(tone);
    proc.processFrame(tone);
    for (let i = 0; i < 5; i++) proc.processFrame(silent);
    expect(proc.getSummary().voicedFrames).toBe(0);

    // 10 voiced frames (>= 3) -> accepted
    for (let i = 0; i < 10; i++) proc.processFrame(tone);
    proc.flush();
    const s = proc.getSummary();
    expect(s.voicedFrames).toBe(10);
    expect(s.dtSec).toBeCloseTo(0.1, 3);
    expect(s.dcCycles).toBeCloseTo(20.0, 0);
  });

  it("excludes non-speech event frames when classifier exclusion is enabled", () => {
    const proc = new StreamingVocalDoseProcessor({ minDurationFrames: 3 });
    const tone = syntheticHarmonic(200, 16000, 400);
    for (let i = 0; i < 5; i++) proc.processFrame(tone, "cough", true);
    proc.flush();
    const s = proc.getSummary();
    expect(s.voicedFrames).toBe(0);
    expect(s.excludedEventCounts.cough).toBe(5);
  });

  it("applies near-field gating heuristic only when enabled", () => {
    const quietTone = syntheticHarmonic(200, 16000, 400, 0.01); // ~ -43 dBFS
    const loudTone = syntheticHarmonic(200, 16000, 400, 0.25);  // ~ -15 dBFS

    const procOff = new StreamingVocalDoseProcessor({
      minDurationFrames: 3,
      nearFieldGatingEnabled: false,
      nearFieldThresholdDb: -25,
    });
    for (let i = 0; i < 5; i++) procOff.processFrame(quietTone);
    procOff.flush();
    expect(procOff.getSummary().voicedFrames).toBe(5);

    const procOn = new StreamingVocalDoseProcessor({
      minDurationFrames: 3,
      nearFieldGatingEnabled: true,
      nearFieldThresholdDb: -25,
    });
    for (let i = 0; i < 5; i++) procOn.processFrame(quietTone);
    for (let i = 0; i < 5; i++) procOn.processFrame(loudTone);
    procOn.flush();
    expect(procOn.getSummary().voicedFrames).toBe(5);
  });

  it("reports classifier state honestly as not-installed by default", () => {
    const clf = new SoundEventClassifier();
    expect(clf.getState()).toBe("not-installed");
    expect(clf.isLoaded()).toBe(false);
  });
});
