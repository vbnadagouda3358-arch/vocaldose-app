/**
 * Export deterministic JS test vectors for Python reference verification
 * in ../vocaldose-eval/tests/fixtures/js_test_vectors.json.
 */
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DSP_CONFIG, StreamingVocalDoseProcessor } from "../src/core/dsp/pipeline";

function buildSineWave(f0: number, sr: number, durationSec: number, amp = 0.25): number[] {
  const n = Math.floor(sr * durationSec);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out.push(amp * (0.7 * Math.sin(2 * Math.PI * f0 * t) + 0.3 * Math.sin(4 * Math.PI * f0 * t)));
  }
  return out;
}

function runVector(name: string, samples: number[]) {
  const proc = new StreamingVocalDoseProcessor(DEFAULT_DSP_CONFIG);
  const frameLen = Math.round((DEFAULT_DSP_CONFIG.sampleRate * DEFAULT_DSP_CONFIG.frameMs) / 1000);
  const hopLen = Math.round((DEFAULT_DSP_CONFIG.sampleRate * DEFAULT_DSP_CONFIG.hopMs) / 1000);
  const frames: Array<{ f0Hz: number; voiced: boolean }> = [];

  for (let i = 0; i + frameLen <= samples.length; i += hopLen) {
    const frame = samples.slice(i, i + frameLen);
    const committed = proc.processFrame(frame, "speech", false);
    for (const f of committed) frames.push({ f0Hz: f.f0Hz, voiced: f.voiced });
  }
  for (const f of proc.flush()) frames.push({ f0Hz: f.f0Hz, voiced: f.voiced });

  const s = proc.getSummary();
  return {
    name,
    samples,
    expected_f0_hz: frames.map((f) => Number(f.f0Hz.toFixed(3))),
    expected_voiced: frames.map((f) => f.voiced),
    expected_dt_sec: Number(s.dtSec.toFixed(4)),
    expected_dc_cycles: Number(s.dcCycles.toFixed(2)),
  };
}

const silence = new Array(3200).fill(0);
const payload = {
  sample_rate: DEFAULT_DSP_CONFIG.sampleRate,
  pipeline_config: {
    frame_ms: DEFAULT_DSP_CONFIG.frameMs,
    hop_ms: DEFAULT_DSP_CONFIG.hopMs,
    fmin_hz: DEFAULT_DSP_CONFIG.fminHz,
    fmax_hz: DEFAULT_DSP_CONFIG.fmaxHz,
    yin_threshold: DEFAULT_DSP_CONFIG.yinThreshold,
    confidence_threshold: DEFAULT_DSP_CONFIG.confidenceThreshold,
    use_adaptive_energy: true,
    adaptive_margin_db: DEFAULT_DSP_CONFIG.adaptiveMarginDb,
    min_energy_db: DEFAULT_DSP_CONFIG.minEnergyDb,
    use_min_duration_filter: true,
    min_voiced_duration_ms: DEFAULT_DSP_CONFIG.minDurationFrames * DEFAULT_DSP_CONFIG.hopMs,
    max_unvoiced_gap_ms: 0.0,
  },
  vectors: [
    runVector("synthetic_silence_then_180hz", [...silence, ...buildSineWave(180, 16000, 0.3), ...silence]),
    runVector("synthetic_silence_then_250hz", [...silence, ...buildSineWave(250, 16000, 0.3), ...silence]),
  ],
};

const outLocal = path.resolve("tests/js_test_vectors.json");
fs.writeFileSync(outLocal, JSON.stringify(payload, null, 2));

const outEval = path.resolve("../vocaldose-eval/tests/fixtures/js_test_vectors.json");
fs.mkdirSync(path.dirname(outEval), { recursive: true });
fs.writeFileSync(outEval, JSON.stringify(payload, null, 2));

console.log(`Exported JS test vectors to ${outLocal} and ${outEval}`);
