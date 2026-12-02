import katex from "katex";
import "katex/dist/katex.min.css";
import type { ClassifierState } from "../core/ml/classifier";

function eq(latex: string): string {
  return `<div class="equation-scroll">${katex.renderToString(latex, {
    displayMode: true,
    throwOnError: false,
  })}</div>`;
}

async function fetchResultsJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(path);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export async function renderMethodPage(
  root: HTMLElement,
  classifierState: ClassifierState = "not-installed"
): Promise<void> {
  const devTuning = await fetchResultsJson<{ best_params?: Record<string, number>; best_dev_mean_f1?: number }>(
    "/results/dev_tuning.json"
  );
  const abSummary = await fetchResultsJson<
    Array<{ method: string; snr: string; f1: number; gpe_50cents: number; vde: number }>
  >("/results/exp_ab_summary.json");

  const vdRows = (abSummary || []).filter((r) => r.method === "vocaldose");

  root.innerHTML = `
    <div class="article-layout">
      <aside class="card toc-card" aria-label="Table of contents">
        <h4>Contents</h4>
        <a href="#m-capture">1. Audio Capture</a>
        <a href="#m-yin">2. YIN Pitch Estimation</a>
        <a href="#m-voicing">3. Streaming Voicing Gate</a>
        <a href="#m-params">4. Parameter Table</a>
        <a href="#m-doses">5. Dose Accumulation</a>
        <a href="#m-eval">6. Evaluation Results</a>
      </aside>
      <article class="card">
        <h2>Signal Processing Method</h2>
        <h3 id="m-capture">1. Audio Capture &amp; Framing</h3>
        <p>Microphone audio is captured via <code>getUserMedia</code> with <code>echoCancellation=false</code>, <code>noiseSuppression=false</code>, and <code>autoGainControl=false</code>, resampled to 16 kHz, and sliced into 25 ms frames (400 samples) with a 10 ms hop (160 samples).</p>

        <h3 id="m-yin">2. YIN Pitch Estimation</h3>
        <p>For each frame, we compute the squared difference function and Cumulative Mean Normalized Difference Function (CMNDF) across lags corresponding to 70–400 Hz:</p>
        ${eq(String.raw`d'(\tau) = \frac{d(\tau)}{\frac{1}{\tau}\sum_{j=1}^{\tau} d(j)}, \quad \hat{\tau} = \tau_{\text{first } < 0.15} + \frac{d'(\tau-1) - d'(\tau+1)}{2\bigl(d'(\tau-1) - 2d'(\tau) + d'(\tau+1)\bigr)}`)}

        <h3 id="m-voicing">3. Streaming Voicing Gate</h3>
        <p>A frame is marked voiced only if its RMS energy exceeds an asymmetric streaming noise-floor estimate by 6.0 dB, YIN confidence satisfies <code>1 - d' &ge; 0.85</code>, and the voiced run lasts at least 3 frames (30 ms).${
          classifierState === "loaded"
            ? " An on-device sound-event model is currently loaded to exclude non-speech events."
            : " Currently running in DSP-only mode (no sound-event model is installed in this build)."
        }</p>

        <h3 id="m-params">4. Parameter Table</h3>
        <div class="table-scroll">
          <table>
            <thead>
              <tr><th>Parameter</th><th>Value</th><th>Source</th></tr>
            </thead>
            <tbody>
              <tr><td>Frame length</td><td>25 ms (400 samples)</td><td>default</td></tr>
              <tr><td>Hop size</td><td>10 ms (160 samples)</td><td>default</td></tr>
              <tr><td>F0 search band</td><td>70–400 Hz</td><td>default</td></tr>
              <tr><td>YIN threshold</td><td>0.15</td><td>default (de Cheveign&eacute; &amp; Kawahara, 2002)${devTuning ? `; dev sweep in results/dev_tuning.json (30 ms): ${devTuning.best_params?.yin_threshold ?? ""}` : ""}</td></tr>
              <tr><td>Confidence threshold</td><td>0.85</td><td>default${devTuning ? `; dev sweep in results/dev_tuning.json (30 ms): ${devTuning.best_params?.confidence_threshold ?? ""}` : ""}</td></tr>
              <tr><td>Noise-floor margin</td><td>6.0 dB</td><td>tuned on dev set, see <code>results/dev_tuning.json</code></td></tr>
              <tr><td>Min voiced duration</td><td>3 frames (30 ms)</td><td>default</td></tr>
            </tbody>
          </table>
        </div>

        <h3 id="m-doses" style="margin-top:1rem;">5. Cumulative Vocal Doses</h3>
        ${eq(String.raw`D_t = \sum_{i} v_i \cdot \Delta t, \quad P_v = 100 \cdot \frac{D_t}{T_{\text{total}}}, \quad D_c = \sum_{i} v_i \cdot F_{0,i} \cdot \Delta t`)}
        <p>Frame RMS in dBFS is reported strictly as a <strong>relative level proxy, uncalibrated</strong>, never as calibrated SPL or distance dose in meters.</p>

        <h3 id="m-eval">6. Real-Data Benchmark (<code>results/exp_ab_summary.json</code>)</h3>
        ${
          vdRows.length > 0
            ? `<div class="table-scroll"><table><thead><tr><th>SNR</th><th>Voicing F1</th><th>GPE (&gt;50c)</th><th>VDE</th></tr></thead><tbody>${vdRows
                .map(
                  (r) =>
                    `<tr><td>${r.snr}</td><td>${r.f1.toFixed(4)}</td><td>${(r.gpe_50cents * 100).toFixed(2)}%</td><td>${(r.vde * 100).toFixed(2)}%</td></tr>`
                )
                .join("")}</tbody></table></div>`
            : `<p>To be reported from <code>results/exp_ab_summary.json</code>.</p>`
        }
      </article>
    </div>
  `;
}

export function renderPrivacyPage(
  root: HTMLElement,
  classifierState: ClassifierState = "not-installed"
): void {
  root.innerHTML = `
    <div class="article-layout">
      <aside class="card toc-card" aria-label="Table of contents">
        <h4>Contents</h4>
        <a href="#p-flow">1. Data-Flow Diagram</a>
        <a href="#p-local">2. Stays on Device</a>
        <a href="#p-sent">3. Optional AI Coach</a>
      </aside>
      <article class="card">
        <h2>Privacy Architecture</h2>
        <h3 id="p-flow">1. On-Device vs. External Data Flow</h3>
        <svg viewBox="0 0 360 320" style="width:100%; max-width:440px; height:auto; margin:0.75rem 0; display:block;" role="img" aria-label="Data flow diagram showing raw audio stays on device">
          <rect x="8" y="8" width="344" height="175" rx="14" fill="var(--brand-soft)" stroke="var(--brand)" stroke-width="2"/>
          <text x="180" y="32" text-anchor="middle" fill="var(--brand)" font-weight="700" font-size="12">ON DEVICE ONLY (NEVER SENT)</text>
          <rect x="20" y="48" width="96" height="48" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="68" y="70" text-anchor="middle" fill="var(--text)" font-size="11" font-weight="600">Mic / WAV</text>
          <text x="68" y="86" text-anchor="middle" fill="var(--muted)" font-size="10">16 kHz PCM</text>

          <rect x="132" y="48" width="96" height="48" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="180" y="70" text-anchor="middle" fill="var(--text)" font-size="11" font-weight="600">DSP Engine</text>
          <text x="180" y="86" text-anchor="middle" fill="var(--muted)" font-size="10">${classifierState === "loaded" ? "YIN + ML" : "YIN + Gate"}</text>

          <rect x="244" y="48" width="96" height="48" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="292" y="70" text-anchor="middle" fill="var(--text)" font-size="11" font-weight="600">IndexedDB</text>
          <text x="292" y="86" text-anchor="middle" fill="var(--muted)" font-size="10">Numeric only</text>

          <text x="180" y="132" text-anchor="middle" fill="var(--muted)" font-size="11">Raw audio frames are discarded</text>
          <text x="180" y="148" text-anchor="middle" fill="var(--muted)" font-size="11">immediately after DSP extraction.</text>

          <line x1="180" y1="183" x2="180" y2="212" stroke="var(--accent)" stroke-width="2" stroke-dasharray="4,4"/>
          <rect x="8" y="212" width="344" height="98" rx="14" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2"/>
          <text x="180" y="236" text-anchor="middle" fill="var(--accent)" font-weight="700" font-size="12">OPT-IN ONLY (/api/coach)</text>
          <text x="180" y="260" text-anchor="middle" fill="var(--text)" font-size="11">Validated Numeric Summary JSON</text>
          <text x="180" y="278" text-anchor="middle" fill="var(--muted)" font-size="10">Dt, Pv, Dc, F0 stats, 7-day numeric history</text>
          <text x="180" y="294" text-anchor="middle" fill="var(--muted)" font-size="10">No audio, no transcripts, no identifiers</text>
        </svg>

        <h3 id="p-local">2. What Stays on Your Device</h3>
        <p>All microphone PCM audio, frame-level pitch estimates, calibrated speaking-level range, and daily history in IndexedDB remain strictly on your device. You can erase all stored data at any time from History or Settings.</p>

        <h3 id="p-sent">3. What Is Sent to AI Coach (Off by Default)</h3>
        <p>Only when you explicitly turn on AI Coach and click send, a schema-validated JSON summary of numeric metrics is sent to <code>/api/coach</code>. You can inspect the exact JSON payload before sending.</p>
      </article>
    </div>
  `;
}

export async function renderLimitationsPage(root: HTMLElement): Promise<void> {
  const dSummary = await fetchResultsJson<
    Record<string, { dt_signed_pct_err?: { mean: number; ci_low: number; ci_high: number } }>
  >("/results/exp_d_summary.json");

  const lowSnrText = dSummary?.["10dB"]?.dt_signed_pct_err && dSummary?.["0dB"]?.dt_signed_pct_err
    ? `Measured in <code>results/exp_d_summary.json</code>: signed Dt error is ${dSummary["10dB"].dt_signed_pct_err.mean.toFixed(1)}% at 10 dB SNR and ${dSummary["0dB"].dt_signed_pct_err.mean.toFixed(1)}% at 0 dB SNR because periodicity confidence gating rejects noisy voiced frames.`
    : "Performance at low SNR is to be reported from the evaluation results.";

  root.innerHTML = `
    <div class="article-layout">
      <aside class="card toc-card" aria-label="Table of contents">
        <h4>Contents</h4>
        <a href="#l-medical">1. Not a Medical Device</a>
        <a href="#l-clinical">2. No Clinical Validation</a>
        <a href="#l-level">3. Uncalibrated Level</a>
        <a href="#l-mic">4. Mic Placement &amp; AGC</a>
        <a href="#l-room">5. Reverb &amp; Babble</a>
        <a href="#l-speaker">6. Speaker Attribution</a>
        <a href="#l-snr">7. Low-SNR Performance</a>
      </aside>
      <article class="card">
        <h2>Known Limitations</h2>
        <h3 id="l-medical">1. Not a Medical Device</h3>
        <p>VocalDose is a self-monitoring wellness tool. It cannot diagnose vocal fold pathology, dysphonia, or any medical condition. Consult an ENT specialist or speech-language pathologist for persistent hoarseness or pain.</p>

        <h3 id="l-clinical">2. No Clinical or Human-Tissue Validation</h3>
        <p>VocalDose has not undergone clinical trials or human-tissue validation. User-set daily limits (including the 3,600 s default example) are not clinically validated thresholds.</p>

        <h3 id="l-level">3. Uncalibrated Level Proxy</h3>
        <p>Consumer microphones vary in sensitivity. Level values are reported strictly as a <strong>relative level proxy, uncalibrated (dBFS)</strong>, not calibrated SPL (dB) or distance dose in meters.</p>

        <h3 id="l-mic">4. Microphone Placement, Distance &amp; Hardware AGC</h3>
        <p>Changes in mouth-to-mic distance alter measured dBFS. Although VocalDose requests <code>autoGainControl=false</code>, some mobile devices and OS audio drivers still enforce automatic gain control in hardware or firmware.</p>

        <h3 id="l-room">5. Reverberation &amp; Background Babble</h3>
        <p>Strong room reverberation and multi-talker babble reduce waveform periodicity and can cause missed voicing or pitch-tracking errors.</p>

        <h3 id="l-speaker">6. Speaker Attribution</h3>
        <p>By default, other voices in the room (such as students or colleagues) are counted as the user's vocal load. The optional <strong>Near-field gating (heuristic)</strong> setting only reduces counting of distant voices based on level—it is not speaker verification.</p>

        <h3 id="l-snr">7. Performance at Low SNR</h3>
        <p>${lowSnrText}</p>
      </article>
    </div>
  `;
}
