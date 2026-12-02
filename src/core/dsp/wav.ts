/**
 * Offline WAV decoder and linear resampler to 16 kHz for File Mode.
 */

export interface DecodedWav {
  sampleRate: number;
  samples: Float32Array;
}

export function decodeWavBuffer(buffer: ArrayBuffer): DecodedWav {
  const view = new DataView(buffer);
  const readStr = (offset: number, len: number): string => {
    let s = "";
    for (let i = 0; i < len; i++) s += String.fromCharCode(view.getUint8(offset + i));
    return s;
  };

  if (readStr(0, 4) !== "RIFF" || readStr(8, 4) !== "WAVE") {
    throw new Error("Invalid WAV header");
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= view.byteLength) {
    const chunkId = readStr(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === "fmt ") {
      audioFormat = view.getUint16(offset + 8, true);
      numChannels = view.getUint16(offset + 10, true);
      sampleRate = view.getUint32(offset + 12, true);
      bitsPerSample = view.getUint16(offset + 22, true);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0) {
    throw new Error("WAV data chunk not found");
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalFrames = Math.floor(dataSize / (bytesPerSample * numChannels));
  const mono = new Float32Array(totalFrames);

  for (let i = 0; i < totalFrames; i++) {
    const pos = dataOffset + i * numChannels * bytesPerSample;
    let sample = 0;
    if (audioFormat === 3 && bitsPerSample === 32) {
      sample = view.getFloat32(pos, true);
    } else if (bitsPerSample === 16) {
      sample = view.getInt16(pos, true) / 32768.0;
    } else if (bitsPerSample === 24) {
      const b0 = view.getUint8(pos);
      const b1 = view.getUint8(pos + 1);
      const b2 = view.getInt8(pos + 2);
      const val = (b2 << 16) | (b1 << 8) | b0;
      sample = val / 8388608.0;
    } else if (bitsPerSample === 32) {
      sample = view.getInt32(pos, true) / 2147483648.0;
    } else {
      throw new Error(`Unsupported WAV format: fmt=${audioFormat}, bits=${bitsPerSample}`);
    }
    mono[i] = sample;
  }

  return { sampleRate, samples: mono };
}

export function resampleLinear(
  samples: Float32Array,
  srcSr: number,
  dstSr = 16000
): Float32Array {
  if (srcSr === dstSr) return samples;
  const ratio = srcSr / dstSr;
  const outLen = Math.floor(samples.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[Math.min(samples.length - 1, idx + 1)] ?? s0;
    out[i] = s0 + frac * (s1 - s0);
  }
  return out;
}
