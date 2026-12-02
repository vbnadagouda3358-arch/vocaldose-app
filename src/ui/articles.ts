import katex from "katex";
import "katex/dist/katex.min.css";

function eq(latex: string): string {
  return katex.renderToString(latex, { displayMode: true, throwOnError: false });
}

export function renderMethodPage(root: HTMLElement): void {
  root.innerHTML = `
    <div class="article-layout">
      <aside class="card toc-card" aria-label="Table of contents">
        <h4>Contents</h4>
        <a href="#m-capture">1. Audio Capture</a>
        <a href="#m-yin">2. YIN Pitch Estimation</a>
        <a href="#m-voicing">3. Streaming Voicing Gate</a>
        <a href="#m-doses">4. Dose Accumulation</a>
        <a href="#m-ml">5. On-Device Event Filter</a>
      </aside>
      <article class="card">
        <h2>Signal Processing Method</h2>
        <h3 id="m-capture">1. Audio Capture & Framing</h3>
        <p>Microphone audio is captured via <code>getUserMedia</code> with <code>echoCancellation</code>, <code>noiseSuppression</code>, and <code>autoGainControl</code> all set to <code>false</code>, resampled to 16 kHz, and sliced into 25 ms frames (400 samples) with a 10 ms hop (160 samples).</p>

        <h3 id="m-yin">2. YIN Pitch Estimation</h3>
        <p>For each frame, we compute the squared difference function and Cumulative Mean Normalized Difference Function (CMNDF) across lags corresponding to 70–400 Hz:</p>
        ${eq(String.raw`d'(\tau) = \frac{d(\tau)}{\frac{1}{\tau}\sum_{j=1}^{\tau} d(j)}, \quad \hat{\tau} = \tau_{\text{first } < 0.15} + \frac{d'(\tau-1) - d'(\tau+1)}{2\bigl(d'(\tau-1) - 2d'(\tau) + d'(\tau+1)\bigr)}`)}

        <h3 id="m-voicing">3. Streaming Voicing Gate</h3>
        <p>A frame is marked voiced only if its RMS energy exceeds an asymmetric streaming noise-floor estimate by 6 dB, YIN confidence satisfies <code>1 - d' &ge; 0.85</code>, and the voiced run lasts at least <code>minDurationFrames</code> (default 3 frames = 30 ms).</p>

        <h3 id="m-doses">4. Cumulative Vocal Doses</h3>
        ${eq(String.raw`D_t = \sum_{i} v_i \cdot \Delta t, \quad P_v = 100 \cdot \frac{D_t}{T_{\text{total}}}, \quad D_c = \sum_{i} v_i \cdot F_{0,i} \cdot \Delta t`)}
        <p>Frame RMS in dBFS is reported strictly as a <strong>relative level proxy, uncalibrated</strong>, never as calibrated SPL or distance dose in meters.</p>

        <h3 id="m-ml">5. On-Device Sound-Event Classifier</h3>
        <p>An optional TensorFlow.js log-mel CNN classifies non-speech events (cough, throat-clear, laughter, clapping) on-device and excludes them from dose accumulation. It can be toggled off for direct DSP-only ablation.</p>
      </article>
    </div>
  `;
}

export function renderPrivacyPage(root: HTMLElement): void {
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
        <svg viewBox="0 0 680 180" style="width:100%; max-width:680px; margin:0.75rem 0;" role="img" aria-label="Data flow diagram showing raw audio stays on device">
          <rect x="10" y="15" width="390" height="150" rx="14" fill="var(--brand-soft)" stroke="var(--brand)" stroke-width="2"/>
          <text x="24" y="40" fill="var(--brand)" font-weight="700" font-size="13">ON DEVICE ONLY (NEVER TRANSMITTED)</text>
          <rect x="24" y="58" width="110" height="44" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="79" y="84" text-anchor="middle" fill="var(--text)" font-size="11">Mic / WAV Audio</text>
          <rect x="150" y="58" width="110" height="44" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="205" y="84" text-anchor="middle" fill="var(--text)" font-size="11">DSP + TF.js</text>
          <rect x="276" y="58" width="110" height="44" rx="8" fill="var(--surface)" stroke="var(--border)"/>
          <text x="331" y="84" text-anchor="middle" fill="var(--text)" font-size="11">IndexedDB</text>
          <text x="205" y="140" text-anchor="middle" fill="var(--muted)" font-size="11">Raw PCM discarded immediately after each frame</text>

          <line x1="400" y1="90" x2="455" y2="90" stroke="var(--accent)" stroke-width="2" stroke-dasharray="5,4"/>
          <rect x="455" y="35" width="215" height="110" rx="14" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="2"/>
          <text x="562" y="60" text-anchor="middle" fill="var(--accent)" font-weight="700" font-size="12">OPT-IN ONLY (/api/coach)</text>
          <text x="562" y="85" text-anchor="middle" fill="var(--text)" font-size="11">Validated Numeric Summary</text>
          <text x="562" y="105" text-anchor="middle" fill="var(--muted)" font-size="10">Dt, Pv, Dc, F0 stats, 7d history</text>
          <text x="562" y="125" text-anchor="middle" fill="var(--muted)" font-size="10">No audio, transcripts, or PII</text>
        </svg>

        <h3 id="p-local">2. What Stays on Your Device</h3>
        <p>All microphone PCM audio, spectrogram buffers, frame-level pitch estimates, and daily history in IndexedDB remain strictly on your device. You can erase all stored data at any time from History or Settings.</p>

        <h3 id="p-sent">3. What Is Sent to AI Coach (Off by Default)</h3>
        <p>Only when you explicitly turn on AI Coach and click send, a schema-validated JSON summary of numeric metrics is sent to <code>/api/coach</code>. You can inspect the exact JSON payload before sending.</p>
      </article>
    </div>
  `;
}

export function renderLimitationsPage(root: HTMLElement): void {
  root.innerHTML = `
    <div class="article-layout">
      <aside class="card toc-card" aria-label="Table of contents">
        <h4>Contents</h4>
        <a href="#l-medical">1. Not a Medical Device</a>
        <a href="#l-level">2. Uncalibrated Level</a>
        <a href="#l-noise">3. Low-SNR Behaviour</a>
      </aside>
      <article class="card">
        <h2>Known Limitations</h2>
        <h3 id="l-medical">1. Not a Medical Device</h3>
        <p>VocalDose is a self-monitoring wellness tool. It cannot diagnose vocal fold pathology, dysphonia, or any medical condition. Consult an ENT specialist or speech-language pathologist for persistent hoarseness or pain.</p>

        <h3 id="l-level">2. Uncalibrated Level Proxy</h3>
        <p>Consumer device microphones vary in sensitivity and AGC behavior. Level values are reported as an <strong>uncalibrated relative level proxy (dBFS)</strong> and should only be compared within the same device and mic placement.</p>

        <h3 id="l-noise">3. Low-SNR Noise</h3>
        <p>In noisy environments (&le; 10 dB SNR), periodicity-based voicing detection becomes conservative and under-estimates true phonation time, as documented in our <code>vocaldose-eval</code> benchmark.</p>
      </article>
    </div>
  `;
}
