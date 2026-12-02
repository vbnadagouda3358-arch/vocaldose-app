import * as tf from "@tensorflow/tfjs";
import type { SoundEventClass } from "../dsp/pipeline";

export const EVENT_CLASSES: SoundEventClass[] = [
  "speech",
  "cough",
  "throat-clear",
  "laughter",
  "clapping",
  "other",
];

/**
 * Compute a lightweight 40-band log-mel energy vector for a 25 ms frame (400 samples @ 16 kHz).
 */
export function computeLogMelFrame(frame: Float32Array, numBands = 40): Float32Array {
  const n = frame.length;
  const nFft = 512;
  const padded = new Float32Array(nFft);
  for (let i = 0; i < n; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    padded[i] = frame[i] * win;
  }

  // Real-input magnitude spectrum via TF.js or direct DFT bins
  const mag = tf.tidy(() => {
    const t = tf.tensor1d(padded);
    const spec = tf.spectral.rfft(t);
    return tf.abs(spec).dataSync() as Float32Array;
  });

  const bands = new Float32Array(numBands);
  const nBins = mag.length;
  for (let b = 0; b < numBands; b++) {
    const start = Math.floor((b * nBins) / numBands);
    const end = Math.max(start + 1, Math.floor(((b + 1) * nBins) / numBands));
    let sum = 0;
    for (let k = start; k < end; k++) sum += mag[k] * mag[k];
    bands[b] = Math.log(sum / (end - start) + 1e-6);
  }
  return bands;
}

export type ClassifierState = "not-installed" | "loading" | "loaded" | "failed";

export class SoundEventClassifier {
  private model: tf.LayersModel | null = null;
  private state: ClassifierState = "not-installed";
  private melBuffer: Float32Array[] = [];
  private readonly windowFrames = 48; // ~0.48 s @ 10 ms hop
  private readonly numBands = 40;
  private lastClass: SoundEventClass = "speech";
  private lastConf = 0;
  private enabled = true;

  getState(): ClassifierState {
    return this.state;
  }

  async load(modelUrl = "/models/sound_event/model.json"): Promise<boolean> {
    this.state = "loading";
    try {
      const head = await fetch(modelUrl, { method: "HEAD" });
      if (!head.ok) {
        this.model = null;
        this.state = "not-installed";
        return false;
      }
      this.model = await tf.loadLayersModel(modelUrl);
      this.state = "loaded";
      return true;
    } catch {
      this.model = null;
      this.state = "failed";
      return false;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isLoaded(): boolean {
    return this.model !== null;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  reset(): void {
    this.melBuffer = [];
    this.lastClass = "speech";
    this.lastConf = 0;
  }

  pushFrame(frame: Float32Array): { eventClass: SoundEventClass; confidence: number } {
    if (!this.enabled || !this.model) {
      return { eventClass: "speech", confidence: 1.0 };
    }
    const mel = computeLogMelFrame(frame, this.numBands);
    this.melBuffer.push(mel);
    if (this.melBuffer.length > this.windowFrames) {
      this.melBuffer.shift();
    }

    // Run inference every 10 frames (100 ms) once buffer is full
    if (this.melBuffer.length === this.windowFrames && this.melBuffer.length % 10 === 0) {
      const probs = tf.tidy(() => {
        const flat = new Float32Array(this.windowFrames * this.numBands);
        for (let i = 0; i < this.windowFrames; i++) {
          flat.set(this.melBuffer[i], i * this.numBands);
        }
        const input = tf.tensor4d(flat, [1, this.windowFrames, this.numBands, 1]);
        const out = this.model!.predict(input) as tf.Tensor;
        return Array.from(out.dataSync());
      });

      let bestIdx = 0;
      for (let i = 1; i < probs.length; i++) {
        if (probs[i] > probs[bestIdx]) bestIdx = i;
      }
      this.lastClass = EVENT_CLASSES[bestIdx] ?? "other";
      this.lastConf = probs[bestIdx] ?? 0;
    }

    return { eventClass: this.lastClass, confidence: this.lastConf };
  }
}
