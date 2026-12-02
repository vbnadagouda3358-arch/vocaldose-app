/**
 * AudioWorkletProcessor that resamples live mic audio to 16 kHz,
 * slices into 25 ms (400 samples) frames with 10 ms (160 samples) hop,
 * and posts raw Float32Array frames to the main thread.
 * Raw audio never leaves the browser.
 */
class VocalDoseCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSr = 16000;
    this.frameLen = 400; // 25 ms @ 16 kHz
    this.hopLen = 160;   // 10 ms @ 16 kHz
    this.ring = new Float32Array(2048);
    this.ringWrite = 0;
    this.phase = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;
    const ch = input[0];
    const ratio = sampleRate / this.targetSr;

    if (this.phase < 0) this.phase = 0;

    // Resample via linear interpolation into ring buffer
    while (this.phase < ch.length) {
      const idx = Math.max(0, Math.min(ch.length - 1, Math.floor(this.phase)));
      const nextIdx = Math.min(ch.length - 1, idx + 1);
      const frac = this.phase - idx;
      const sample = ch[idx] + frac * (ch[nextIdx] - ch[idx]);
      this.ring[this.ringWrite++] = Number.isFinite(sample) ? sample : 0;
      this.phase += ratio;

      if (this.ringWrite >= this.frameLen) {
        const frame = this.ring.slice(0, this.frameLen);
        this.port.postMessage({ type: "frame", frame }, [frame.buffer]);
        // Shift by hopLen
        this.ring.copyWithin(0, this.hopLen, this.ringWrite);
        this.ringWrite -= this.hopLen;
      }
    }
    this.phase -= ch.length;
    return true;
  }
}

registerProcessor("vocaldose-capture", VocalDoseCaptureProcessor);
