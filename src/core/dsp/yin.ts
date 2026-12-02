/**
 * YIN fundamental frequency estimator (de Cheveigne & Kawahara, 2002).
 * Parameters: 16 kHz, 25 ms frames (400 samples), 10 ms hop (160 samples),
 * search band 70-400 Hz, absolute threshold 0.15.
 */

export interface YinFrameResult {
  f0Hz: number;
  confidence: number;
  cmndfMin: number;
}

export function computeDifferenceFunction(
  frame: Float32Array | number[],
  maxLag: number
): Float64Array {
  const n = frame.length;
  const w = n - maxLag;
  const d = new Float64Array(maxLag + 1);
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let j = 0; j < w; j++) {
      const diff = frame[j] - frame[j + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  return d;
}

export function computeCmndf(d: Float64Array): Float64Array {
  const cmndf = new Float64Array(d.length);
  cmndf[0] = 1.0;
  let runningSum = 0.0;
  for (let tau = 1; tau < d.length; tau++) {
    runningSum += d[tau];
    if (runningSum > 1e-12) {
      cmndf[tau] = d[tau] / (runningSum / tau);
    } else {
      cmndf[tau] = 1.0;
    }
  }
  return cmndf;
}

export function parabolicInterpolation(
  y: Float64Array,
  idx: number
): { tau: number; value: number } {
  if (idx <= 0 || idx >= y.length - 1) {
    return { tau: idx, value: y[idx] };
  }
  const ym1 = y[idx - 1];
  const y0 = y[idx];
  const yp1 = y[idx + 1];
  const denom = 2.0 * (ym1 - 2.0 * y0 + yp1);
  if (Math.abs(denom) < 1e-12) {
    return { tau: idx, value: y0 };
  }
  // Exact vertex formula: delta = (y[-1] - y[+1]) / (2*(y[-1] - 2*y[0] + y[+1]))
  const rawDelta = (ym1 - yp1) / denom;
  const delta = Math.max(-0.5, Math.min(0.5, rawDelta));
  const betterTau = idx + delta;
  const betterVal = Math.max(0.0, Math.min(1.0, y0 - 0.25 * (ym1 - yp1) * delta));
  return { tau: betterTau, value: betterVal };
}

export function yinFrame(
  frame: Float32Array | number[],
  sr = 16000,
  fmin = 70,
  fmax = 400,
  threshold = 0.15
): YinFrameResult {
  const n = frame.length;
  const tauMin = Math.max(2, Math.floor(sr / fmax));
  const tauMax = Math.min(Math.floor(n / 2), Math.ceil(sr / fmin));
  if (tauMax <= tauMin) {
    return { f0Hz: 0, confidence: 0, cmndfMin: 1 };
  }

  const d = computeDifferenceFunction(frame, tauMax);
  const cmndf = computeCmndf(d);

  let tauEst = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= tauMax && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      tauEst = tau;
      break;
    }
  }

  if (tauEst === -1) {
    let bestVal = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmndf[tau] < bestVal) {
        bestVal = cmndf[tau];
        tauEst = tau;
      }
    }
  }

  const { tau: betterTau, value: cmndfMin } = parabolicInterpolation(cmndf, tauEst);
  if (betterTau <= 0) {
    return { f0Hz: 0, confidence: 0, cmndfMin: 1 };
  }

  const f0Hz = sr / betterTau;
  if (f0Hz < fmin || f0Hz > fmax) {
    return { f0Hz: 0, confidence: 0, cmndfMin };
  }

  const confidence = Math.max(0, Math.min(1, 1.0 - cmndfMin));
  return { f0Hz, confidence, cmndfMin };
}
