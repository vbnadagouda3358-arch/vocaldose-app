import { yinFrame } from "./yin";

export interface DspConfig {
  sampleRate: number;
  frameMs: number;
  hopMs: number;
  fminHz: number;
  fmaxHz: number;
  yinThreshold: number;
  confidenceThreshold: number;
  adaptiveMarginDb: number;
  minEnergyDb: number;
  minDurationFrames: number;
  noiseFloorInitDb: number;
  nearFieldGatingEnabled?: boolean;
  nearFieldThresholdDb?: number | null;
}

export const DEFAULT_DSP_CONFIG: DspConfig = {
  sampleRate: 16000,
  frameMs: 25,
  hopMs: 10,
  fminHz: 70,
  fmaxHz: 400,
  yinThreshold: 0.15,
  confidenceThreshold: 0.85,
  adaptiveMarginDb: 6.0,
  minEnergyDb: -55.0,
  minDurationFrames: 3,
  noiseFloorInitDb: -55.0,
  nearFieldGatingEnabled: false,
  nearFieldThresholdDb: null,
};

export type SoundEventClass =
  | "speech"
  | "cough"
  | "throat-clear"
  | "laughter"
  | "clapping"
  | "other";

export interface FrameOutput {
  frameIndex: number;
  timeSec: number;
  f0Hz: number;
  confidence: number;
  energyDb: number;
  noiseFloorDb: number;
  energyThresholdDb: number;
  rawVoiced: boolean;
  voiced: boolean;
  excludedByEvent: boolean;
  eventClass: SoundEventClass;
}

export interface DoseSummaryStats {
  totalFrames: number;
  voicedFrames: number;
  totalTimeSec: number;
  dtSec: number;
  pvPct: number;
  dcCycles: number;
  meanF0Hz: number;
  medianF0Hz: number;
  minF0Hz: number;
  maxF0Hz: number;
  relativeLevelProxyMeanDb: number;
  relativeLevelProxyMaxDb: number;
  longestContinuousVoicingSec: number;
  restGapsCount: number;
  excludedEventCounts: Record<Exclude<SoundEventClass, "speech" | "other">, number>;
  noiseFloorDb: number;
}

export function frameEnergyDbfs(frame: Float32Array | number[]): number {
  let sumSq = 0;
  for (let i = 0; i < frame.length; i++) {
    const v = frame[i];
    if (Number.isFinite(v)) sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, frame.length) + 1e-12);
  return 20.0 * Math.log10(rms + 1e-12);
}

/**
 * Fully streaming vocal dose processor.
 * Uses a running noise-floor estimate (never whole-recording peak)
 * and a streaming minimum-duration buffer.
 */
export class StreamingVocalDoseProcessor {
  readonly config: DspConfig;
  private frameIndex = 0;
  private noiseFloorDb: number;
  private pendingFrames: FrameOutput[] = [];
  private inVoicedRun = false;
  private voicedFrames = 0;
  private dtSec = 0;
  private dcCycles = 0;
  private currentContinuousVoicedFrames = 0;
  private maxContinuousVoicedFrames = 0;
  private restGapsCount = 0;
  private unvoicedRunFrames = 0;
  private f0Values: number[] = [];
  private levelProxyValues: number[] = [];
  private excludedCounts: Record<"cough" | "throat-clear" | "laughter" | "clapping", number> = {
    cough: 0,
    "throat-clear": 0,
    laughter: 0,
    clapping: 0,
  };

  constructor(config: Partial<DspConfig> = {}) {
    this.config = { ...DEFAULT_DSP_CONFIG, ...config };
    this.noiseFloorDb = this.config.noiseFloorInitDb;
  }

  reset(): void {
    this.frameIndex = 0;
    this.noiseFloorDb = this.config.noiseFloorInitDb;
    this.pendingFrames = [];
    this.inVoicedRun = false;
    this.voicedFrames = 0;
    this.dtSec = 0;
    this.dcCycles = 0;
    this.currentContinuousVoicedFrames = 0;
    this.maxContinuousVoicedFrames = 0;
    this.restGapsCount = 0;
    this.unvoicedRunFrames = 0;
    this.f0Values = [];
    this.levelProxyValues = [];
    this.excludedCounts = { cough: 0, "throat-clear": 0, laughter: 0, clapping: 0 };
  }

  private updateNoiseFloor(energyDb: number): void {
    // Asymmetric streaming tracker: adapts fast downward to quiet frames,
    // very slowly upward so speech doesn't inflate the noise floor.
    if (energyDb < this.noiseFloorDb) {
      this.noiseFloorDb = 0.85 * this.noiseFloorDb + 0.15 * energyDb;
    } else if (energyDb < this.noiseFloorDb + this.config.adaptiveMarginDb) {
      this.noiseFloorDb = 0.98 * this.noiseFloorDb + 0.02 * energyDb;
    }
    this.noiseFloorDb = Math.max(-80.0, Math.min(-15.0, this.noiseFloorDb));
  }

  processFrame(
    frame: Float32Array | number[],
    eventClass: SoundEventClass = "speech",
    useClassifierExclusion = true
  ): FrameOutput[] {
    const hopSec = this.config.hopMs / 1000.0;
    const idx = this.frameIndex++;
    const timeSec = (idx * this.config.hopMs + this.config.frameMs / 2.0) / 1000.0;

    const energyDb = frameEnergyDbfs(frame);
    this.updateNoiseFloor(energyDb);
    const energyThresholdDb = Math.max(
      this.config.minEnergyDb,
      this.noiseFloorDb + this.config.adaptiveMarginDb
    );

    const { f0Hz, confidence } = yinFrame(
      frame,
      this.config.sampleRate,
      this.config.fminHz,
      this.config.fmaxHz,
      this.config.yinThreshold
    );

    const isExcludedEvent =
      useClassifierExclusion &&
      (eventClass === "cough" ||
        eventClass === "throat-clear" ||
        eventClass === "laughter" ||
        eventClass === "clapping");

    if (isExcludedEvent) {
      this.excludedCounts[eventClass]++;
    }

    const nearFieldOk =
      !this.config.nearFieldGatingEnabled ||
      this.config.nearFieldThresholdDb == null ||
      energyDb >= this.config.nearFieldThresholdDb;

    const rawVoiced =
      !isExcludedEvent &&
      nearFieldOk &&
      energyDb >= energyThresholdDb &&
      confidence >= this.config.confidenceThreshold &&
      f0Hz >= this.config.fminHz &&
      f0Hz <= this.config.fmaxHz;

    const frameOut: FrameOutput = {
      frameIndex: idx,
      timeSec,
      f0Hz: rawVoiced ? f0Hz : 0,
      confidence,
      energyDb,
      noiseFloorDb: this.noiseFloorDb,
      energyThresholdDb,
      rawVoiced,
      voiced: false,
      excludedByEvent: isExcludedEvent,
      eventClass,
    };

    const committed: FrameOutput[] = [];
    const minFrames = Math.max(1, this.config.minDurationFrames);

    if (rawVoiced) {
      if (this.inVoicedRun) {
        frameOut.voiced = true;
        this.accumulateVoiced(frameOut, hopSec);
        committed.push(frameOut);
      } else {
        this.pendingFrames.push(frameOut);
        if (this.pendingFrames.length >= minFrames) {
          this.inVoicedRun = true;
          while (this.pendingFrames.length > 0) {
            const pf = this.pendingFrames.shift()!;
            pf.voiced = true;
            this.accumulateVoiced(pf, hopSec);
            committed.push(pf);
          }
        }
      }
    } else {
      this.inVoicedRun = false;
      if (this.pendingFrames.length > 0) {
        // Pending run was shorter than minDurationFrames -> reject
        for (const pf of this.pendingFrames) {
          pf.voiced = false;
          pf.f0Hz = 0;
          this.accumulateUnvoiced();
          committed.push(pf);
        }
        this.pendingFrames = [];
      }
      this.accumulateUnvoiced();
      committed.push(frameOut);
    }

    return committed;
  }

  flush(): FrameOutput[] {
    const hopSec = this.config.hopMs / 1000.0;
    const minFrames = Math.max(1, this.config.minDurationFrames);
    const out: FrameOutput[] = [];
    const accept = this.pendingFrames.length >= minFrames;
    for (const pf of this.pendingFrames) {
      if (accept) {
        pf.voiced = true;
        this.accumulateVoiced(pf, hopSec);
      } else {
        pf.voiced = false;
        pf.f0Hz = 0;
        this.accumulateUnvoiced();
      }
      out.push(pf);
    }
    this.pendingFrames = [];
    return out;
  }

  private accumulateVoiced(pf: FrameOutput, hopSec: number): void {
    this.voicedFrames++;
    this.dtSec += hopSec;
    this.dcCycles += pf.f0Hz * hopSec;
    this.f0Values.push(pf.f0Hz);
    this.levelProxyValues.push(pf.energyDb);

    if (this.unvoicedRunFrames >= 50) {
      // >= 0.5 s pause counts as a rest gap between phonation bouts
      this.restGapsCount++;
    }
    this.unvoicedRunFrames = 0;
    this.currentContinuousVoicedFrames++;
    if (this.currentContinuousVoicedFrames > this.maxContinuousVoicedFrames) {
      this.maxContinuousVoicedFrames = this.currentContinuousVoicedFrames;
    }
  }

  private accumulateUnvoiced(): void {
    this.currentContinuousVoicedFrames = 0;
    this.unvoicedRunFrames++;
  }

  getSummary(): DoseSummaryStats {
    const hopSec = this.config.hopMs / 1000.0;
    const totalTimeSec = this.frameIndex * hopSec;
    const pvPct = totalTimeSec > 0 ? (100.0 * this.dtSec) / totalTimeSec : 0;

    let meanF0Hz = 0;
    let medianF0Hz = 0;
    let minF0Hz = 0;
    let maxF0Hz = 0;
    if (this.f0Values.length > 0) {
      const sorted = [...this.f0Values].sort((a, b) => a - b);
      meanF0Hz = this.f0Values.reduce((a, b) => a + b, 0) / this.f0Values.length;
      medianF0Hz = sorted[Math.floor(sorted.length / 2)];
      minF0Hz = sorted[0];
      maxF0Hz = sorted[sorted.length - 1];
    }

    let relativeLevelProxyMeanDb = -80;
    let relativeLevelProxyMaxDb = -80;
    if (this.levelProxyValues.length > 0) {
      relativeLevelProxyMeanDb =
        this.levelProxyValues.reduce((a, b) => a + b, 0) / this.levelProxyValues.length;
      relativeLevelProxyMaxDb = Math.max(...this.levelProxyValues);
    }

    return {
      totalFrames: this.frameIndex,
      voicedFrames: this.voicedFrames,
      totalTimeSec,
      dtSec: this.dtSec,
      pvPct,
      dcCycles: this.dcCycles,
      meanF0Hz,
      medianF0Hz,
      minF0Hz,
      maxF0Hz,
      relativeLevelProxyMeanDb,
      relativeLevelProxyMaxDb,
      longestContinuousVoicingSec: this.maxContinuousVoicedFrames * hopSec,
      restGapsCount: this.restGapsCount,
      excludedEventCounts: { ...this.excludedCounts },
      noiseFloorDb: this.noiseFloorDb,
    };
  }
}
