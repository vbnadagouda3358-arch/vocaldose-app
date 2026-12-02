import "./styles.css";
import { Chart, registerables } from "chart.js";
import {
  computeRollingBaseline,
  flagUnusualDay,
  projectTimeToLimitSec,
  type DailyNumericSummary,
} from "./core/baseline/baseline";
import { requestCoachAdvice } from "./core/coach/client";
import type { CoachLanguage, CoachPayload } from "./core/coach/schema";
import {
  DEFAULT_DSP_CONFIG,
  StreamingVocalDoseProcessor,
  frameEnergyDbfs,
  type FrameOutput,
  type SoundEventClass,
} from "./core/dsp/pipeline";
import { decodeWavBuffer, resampleLinear } from "./core/dsp/wav";
import { SoundEventClassifier } from "./core/ml/classifier";
import {
  DEFAULT_SETTINGS,
  deleteAllLocalData,
  exportSummariesCsv,
  exportWeeklyPdfReport,
  getAllDailySummaries,
  loadSettings,
  saveDailySummary,
  saveSettings,
  type UserSettings,
} from "./core/storage/db";

Chart.register(...registerables);

type PageId =
  | "monitor"
  | "history"
  | "coach"
  | "about"
  | "privacy"
  | "limitations"
  | "settings";

let settings: UserSettings = { ...DEFAULT_SETTINGS };
let currentPage: PageId = "monitor";
let processor = new StreamingVocalDoseProcessor({
  minDurationFrames: settings.minDurationFrames,
});
const classifier = new SoundEventClassifier();

let isMonitoring = false;
let audioCtx: AudioContext | null = null;
let micStream: MediaStream | null = null;
let workletNode: AudioWorkletNode | null = null;

// Live chart & histogram buffers
const f0HistBins = new Array(17).fill(0); // 70..410 Hz in 20 Hz bins
const lvlHistBins = new Array(14).fill(0); // -65..0 dBFS in 5 dB bins
const timelineTimes: string[] = [];
const timelineF0: Array<number | null> = [];
const timelineEvents: Array<number | null> = [];
let continuousVoicingAlerted = false;
let currentContinuousSec = 0;

let f0HistChart: Chart | null = null;
let lvlHistChart: Chart | null = null;
let timelineChart: Chart | null = null;
let weeklyChart: Chart | null = null;
let fatigueChart: Chart | null = null;

function todayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildCoachPayload(
  history: DailyNumericSummary[],
  question?: string
): CoachPayload {
  const s = processor.getSummary();
  const excludedTotal =
    s.excludedEventCounts.cough +
    s.excludedEventCounts["throat-clear"] +
    s.excludedEventCounts.laughter +
    s.excludedEventCounts.clapping;

  return {
    language: settings.language,
    dtSec: Number(s.dtSec.toFixed(2)),
    pvPct: Number(s.pvPct.toFixed(2)),
    dcCycles: Number(s.dcCycles.toFixed(1)),
    f0Stats: {
      meanHz: Number(s.meanF0Hz.toFixed(1)),
      medianHz: Number(s.medianF0Hz.toFixed(1)),
      minHz: Number(s.minF0Hz.toFixed(1)),
      maxHz: Number(s.maxF0Hz.toFixed(1)),
    },
    levelProxyStats: {
      meanDb: Number(s.relativeLevelProxyMeanDb.toFixed(1)),
      maxDb: Number(s.relativeLevelProxyMaxDb.toFixed(1)),
    },
    longestContinuousVoicingSec: Number(s.longestContinuousVoicingSec.toFixed(2)),
    restGapsCount: s.restGapsCount,
    excludedEventsTotal: excludedTotal,
    userLimit: {
      metric: settings.limitMetric,
      value: settings.limitValue,
    },
    history7d: history.slice(-7).map((d) => ({
      date: d.date,
      dtSec: Number(d.dtSec.toFixed(2)),
      pvPct: Number(d.pvPct.toFixed(2)),
      dcCycles: Number(d.dcCycles.toFixed(1)),
    })),
    ...(question ? { question } : {}),
  };
}

function renderShell(): void {
  const app = document.getElementById("app")!;
  const navItems: Array<[PageId, string]> = [
    ["monitor", "Monitor"],
    ["history", "History"],
    ["coach", "AI Coach"],
    ["about", "About / Method"],
    ["privacy", "Privacy"],
    ["limitations", "Limitations"],
    ["settings", "Settings"],
  ];

  app.innerHTML = `
    <div class="disclaimer-banner" role="note">
      Self-monitoring wellness tool only — NOT a medical device, NOT a diagnosis. Raw audio never leaves your device.
    </div>
    <header>
      <h1>VocalDose</h1>
      <nav aria-label="Main navigation">
        ${navItems
          .map(
            ([id, label]) =>
              `<button type="button" data-page="${id}" ${
                currentPage === id ? 'aria-current="page"' : ""
              }>${label}</button>`
          )
          .join("")}
      </nav>
    </header>
    <main id="page-root"></main>
  `;

  app.querySelectorAll("nav button").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentPage = btn.getAttribute("data-page") as PageId;
      renderShell();
      void renderPage();
    });
  });
}

async function renderPage(): Promise<void> {
  const root = document.getElementById("page-root")!;
  if (currentPage === "monitor") renderMonitorPage(root);
  else if (currentPage === "history") await renderHistoryPage(root);
  else if (currentPage === "coach") await renderCoachPage(root);
  else if (currentPage === "about") renderAboutPage(root);
  else if (currentPage === "privacy") renderPrivacyPage(root);
  else if (currentPage === "limitations") renderLimitationsPage(root);
  else if (currentPage === "settings") renderSettingsPage(root);
}

function renderMonitorPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2>Live Vocal Load Monitor</h2>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:center; margin-bottom:0.75rem;">
        <button id="btn-toggle-mic" class="btn">${isMonitoring ? "Stop Mic" : "Start Live Monitor"}</button>
        <button id="btn-mic-check" class="btn btn-secondary">60s Mic Check (Onboarding)</button>
        <button id="btn-save-today" class="btn btn-secondary">Save Today's Summary</button>
        <label style="margin-left:auto; font-size:0.9rem;">
          <input type="checkbox" id="chk-ml-toggle" ${settings.mlClassifierEnabled ? "checked" : ""} />
          On-device Event Classifier (${classifier.isLoaded() ? "TF.js loaded" : "fallback/no model file"})
        </label>
      </div>
      <div id="mic-status" class="alert alert-ok hidden" role="status"></div>
      <div id="rest-alert" class="alert alert-warn hidden" role="alert"></div>

      <div class="grid-metrics">
        <div class="metric-box"><div class="metric-label">Voicing</div><div id="m-voicing" class="metric-val">Idle</div></div>
        <div class="metric-box"><div class="metric-label">Live F0 (Hz)</div><div id="m-f0" class="metric-val">—</div></div>
        <div class="metric-box"><div class="metric-label">Relative Level Proxy (Uncalibrated)</div><div id="m-lvl" class="metric-val">— dBFS</div></div>
        <div class="metric-box"><div class="metric-label">Time Dose Dt</div><div id="m-dt" class="metric-val">0.0 s</div></div>
        <div class="metric-box"><div class="metric-label">Phonation Pv</div><div id="m-pv" class="metric-val">0.0 %</div></div>
        <div class="metric-box"><div class="metric-label">Cycle Dose Dc</div><div id="m-dc" class="metric-val">0</div></div>
        <div class="metric-box"><div class="metric-label">Excluded Non-Speech</div><div id="m-excl" class="metric-val">0</div></div>
        <div class="metric-box"><div class="metric-label">Noise Floor Est.</div><div id="m-nf" class="metric-val">-55.0 dBFS</div></div>
      </div>

      <div style="margin-top:1rem;">
        <div style="display:flex; justify-content:space-between; font-size:0.9rem;">
          <span>Daily Personal Limit Progress (<em>user-set; default is an example, not clinically validated</em>)</span>
          <span id="m-limit-pct">0%</span>
        </div>
        <div class="progress-track"><div id="limit-bar" class="progress-fill"></div></div>
        <div id="m-eta" style="font-size:0.85rem; color:var(--muted);">Projected time to limit: —</div>
      </div>
    </section>

    <section class="card">
      <h3>File Mode (Offline WAV Analysis)</h3>
      <p style="font-size:0.9rem; color:var(--muted);">Drop or select a WAV file to run the exact same streaming DSP pipeline offline in your browser.</p>
      <input type="file" id="wav-file-input" accept=".wav,audio/wav" aria-label="Upload WAV file for offline analysis" />
    </section>

    <section class="card">
      <h3>Real-Time Activity & Distributions</h3>
      <div class="chart-row">
        <div><canvas id="chart-timeline" aria-label="Voiced activity and events timeline"></canvas></div>
        <div><canvas id="chart-f0-hist" aria-label="F0 histogram"></canvas></div>
        <div><canvas id="chart-lvl-hist" aria-label="Relative level proxy histogram"></canvas></div>
      </div>
    </section>
  `;

  initMonitorCharts();
  updateMonitorDisplay();

  document.getElementById("btn-toggle-mic")!.addEventListener("click", () => {
    if (isMonitoring) stopLiveMonitor();
    else void startLiveMonitor(false);
  });

  document.getElementById("btn-mic-check")!.addEventListener("click", () => {
    void startLiveMonitor(true);
  });

  document.getElementById("btn-save-today")!.addEventListener("click", async () => {
    const s = processor.getSummary();
    const excludedTotal =
      s.excludedEventCounts.cough +
      s.excludedEventCounts["throat-clear"] +
      s.excludedEventCounts.laughter +
      s.excludedEventCounts.clapping;
    await saveDailySummary({
      date: todayDateStr(),
      dtSec: s.dtSec,
      pvPct: s.pvPct,
      dcCycles: s.dcCycles,
      meanF0Hz: s.meanF0Hz,
      relativeLevelProxyMeanDb: s.relativeLevelProxyMeanDb,
      longestContinuousVoicingSec: s.longestContinuousVoicingSec,
      restGapsCount: s.restGapsCount,
      excludedEventsTotal: excludedTotal,
    });
    const status = document.getElementById("mic-status")!;
    status.className = "alert alert-ok";
    status.textContent = `Saved numeric summary for ${todayDateStr()} to IndexedDB.`;
    status.classList.remove("hidden");
  });

  document.getElementById("chk-ml-toggle")!.addEventListener("change", async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    settings.mlClassifierEnabled = checked;
    classifier.setEnabled(checked);
    await saveSettings(settings);
  });

  document.getElementById("wav-file-input")!.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const decoded = decodeWavBuffer(buf);
    const resampled = resampleLinear(decoded.samples, decoded.sampleRate, 16000);
    processor.reset();
    classifier.reset();
    f0HistBins.fill(0);
    lvlHistBins.fill(0);
    timelineTimes.length = 0;
    timelineF0.length = 0;
    timelineEvents.length = 0;

    const frameLen = 400;
    const hopLen = 160;
    for (let i = 0; i + frameLen <= resampled.length; i += hopLen) {
      const frame = resampled.subarray(i, i + frameLen);
      const { eventClass } = classifier.pushFrame(frame);
      const out = processor.processFrame(frame, eventClass, settings.mlClassifierEnabled);
      for (const fo of out) ingestCommittedFrame(fo);
    }
    for (const fo of processor.flush()) ingestCommittedFrame(fo);
    updateMonitorDisplay();
    const status = document.getElementById("mic-status")!;
    status.className = "alert alert-ok";
    status.textContent = `Analyzed ${file.name} (${(resampled.length / 16000).toFixed(1)} s) offline.`;
    status.classList.remove("hidden");
  });
}

function initMonitorCharts(): void {
  const tlCtx = document.getElementById("chart-timeline") as HTMLCanvasElement | null;
  const f0Ctx = document.getElementById("chart-f0-hist") as HTMLCanvasElement | null;
  const lvlCtx = document.getElementById("chart-lvl-hist") as HTMLCanvasElement | null;
  if (!tlCtx || !f0Ctx || !lvlCtx) return;

  timelineChart?.destroy();
  f0HistChart?.destroy();
  lvlHistChart?.destroy();

  timelineChart = new Chart(tlCtx, {
    type: "line",
    data: {
      labels: timelineTimes,
      datasets: [
        { label: "F0 (Hz)", data: timelineF0, borderColor: "#0f4c5c", spanGaps: false, pointRadius: 1 },
        { label: "Excluded Event", data: timelineEvents, borderColor: "#e36414", showLine: false, pointRadius: 4 },
      ],
    },
    options: { animation: false, scales: { y: { min: 0, max: 420 } } },
  });

  f0HistChart = new Chart(f0Ctx, {
    type: "bar",
    data: {
      labels: f0HistBins.map((_, i) => `${70 + i * 20}`),
      datasets: [{ label: "F0 Histogram (Hz)", data: f0HistBins, backgroundColor: "#0f4c5c" }],
    },
    options: { animation: false },
  });

  lvlHistChart = new Chart(lvlCtx, {
    type: "bar",
    data: {
      labels: lvlHistBins.map((_, i) => `${-65 + i * 5}`),
      datasets: [{ label: "Relative Level Proxy (dBFS, uncalibrated)", data: lvlHistBins, backgroundColor: "#5f0f40" }],
    },
    options: { animation: false },
  });
}

function ingestCommittedFrame(fo: FrameOutput): void {
  if (fo.voiced) {
    currentContinuousSec += DEFAULT_DSP_CONFIG.hopMs / 1000.0;
    const f0Bin = Math.min(f0HistBins.length - 1, Math.max(0, Math.floor((fo.f0Hz - 70) / 20)));
    f0HistBins[f0Bin]++;
    const lvlBin = Math.min(lvlHistBins.length - 1, Math.max(0, Math.floor((fo.energyDb + 65) / 5)));
    lvlHistBins[lvlBin]++;
  } else {
    currentContinuousSec = 0;
    continuousVoicingAlerted = false;
  }

  if (fo.frameIndex % 10 === 0) {
    timelineTimes.push(fo.timeSec.toFixed(1));
    timelineF0.push(fo.voiced ? Number(fo.f0Hz.toFixed(1)) : null);
    timelineEvents.push(fo.excludedByEvent ? 380 : null);
    if (timelineTimes.length > 120) {
      timelineTimes.shift();
      timelineF0.shift();
      timelineEvents.shift();
    }
  }
}

function updateMonitorDisplay(): void {
  if (currentPage !== "monitor") return;
  const s = processor.getSummary();
  const excludedTotal =
    s.excludedEventCounts.cough +
    s.excludedEventCounts["throat-clear"] +
    s.excludedEventCounts.laughter +
    s.excludedEventCounts.clapping;

  const setTxt = (id: string, txt: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setTxt("m-dt", `${s.dtSec.toFixed(1)} s`);
  setTxt("m-pv", `${s.pvPct.toFixed(1)} %`);
  setTxt("m-dc", `${s.dcCycles.toFixed(0)}`);
  setTxt("m-excl", `${excludedTotal}`);
  setTxt("m-nf", `${s.noiseFloorDb.toFixed(1)} dBFS`);
  setTxt("m-f0", timelineF0[timelineF0.length - 1] ? `${timelineF0[timelineF0.length - 1]} Hz` : "—");
  setTxt("m-lvl", `${s.relativeLevelProxyMeanDb.toFixed(1)} dBFS`);
  setTxt("m-voicing", currentContinuousSec > 0 ? "Voiced" : "Unvoiced");

  const curVal = settings.limitMetric === "dtSec" ? s.dtSec : s.dcCycles;
  const pct = settings.limitValue > 0 ? Math.min(100, (100 * curVal) / settings.limitValue) : 0;
  setTxt("m-limit-pct", `${pct.toFixed(0)}%`);
  const bar = document.getElementById("limit-bar");
  if (bar) {
    bar.style.width = `${pct.toFixed(1)}%`;
    bar.className = `progress-fill ${pct >= 100 ? "limit" : pct >= 80 ? "warn" : ""}`;
  }

  const etaSec = projectTimeToLimitSec(curVal, settings.limitValue, s.totalTimeSec);
  setTxt(
    "m-eta",
    etaSec === null
      ? "Projected time to limit: —"
      : etaSec === 0
      ? "Daily personal limit reached (100%). Consider resting your voice."
      : `Projected time to reach limit at current rate: ${(etaSec / 60).toFixed(1)} min`
  );

  const restAlert = document.getElementById("rest-alert");
  if (restAlert) {
    if (currentContinuousSec >= settings.restReminderSec && !continuousVoicingAlerted) {
      continuousVoicingAlerted = true;
      restAlert.textContent = `Continuous voicing exceeded ${settings.restReminderSec}s. Consider a brief vocal rest and sip of water.`;
      restAlert.classList.remove("hidden");
    } else if (currentContinuousSec === 0) {
      restAlert.classList.add("hidden");
    }
  }

  timelineChart?.update("none");
  f0HistChart?.update("none");
  lvlHistChart?.update("none");
}

async function startLiveMonitor(micCheckMode: boolean): Promise<void> {
  const status = document.getElementById("mic-status");
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch {
    if (status) {
      status.className = "alert alert-danger";
      status.textContent =
        "Microphone permission was denied or unavailable. Enable mic access in browser settings or use File Mode below.";
      status.classList.remove("hidden");
    }
    return;
  }

  await classifier.load();
  classifier.setEnabled(settings.mlClassifierEnabled);

  audioCtx = new AudioContext();
  await audioCtx.audioWorklet.addModule("/vocaldose-worklet.js");
  const src = audioCtx.createMediaStreamSource(micStream);
  workletNode = new AudioWorkletNode(audioCtx, "vocaldose-capture");

  let micCheckFrames = 0;
  let micCheckQuietCount = 0;
  let uiTick = 0;

  workletNode.port.onmessage = (ev) => {
    if (ev.data?.type !== "frame") return;
    const frame = ev.data.frame as Float32Array;
    if (micCheckMode) {
      micCheckFrames++;
      const eDb = frameEnergyDbfs(frame);
      if (eDb > -40) micCheckQuietCount++;
      if (status && micCheckFrames % 10 === 0) {
        const sec = (micCheckFrames * 0.01).toFixed(0);
        const noisy = micCheckQuietCount / micCheckFrames > 0.5;
        status.className = `alert ${noisy ? "alert-warn" : "alert-ok"}`;
        status.textContent = `Mic Check (${sec}/60s): level ${eDb.toFixed(1)} dBFS. ${
          noisy ? "Room appears noisy (> -40 dBFS); consider moving to a quieter spot." : "Noise floor looks good."
        }`;
        status.classList.remove("hidden");
      }
      if (micCheckFrames >= 6000) stopLiveMonitor();
      return;
    }

    const { eventClass } = classifier.pushFrame(frame);
    const committed = processor.processFrame(frame, eventClass as SoundEventClass, settings.mlClassifierEnabled);
    for (const fo of committed) ingestCommittedFrame(fo);
    uiTick++;
    if (uiTick % 10 === 0) updateMonitorDisplay();
  };

  src.connect(workletNode);
  workletNode.connect(audioCtx.destination);
  isMonitoring = true;
  if (currentPage === "monitor") renderMonitorPage(document.getElementById("page-root")!);
}

function stopLiveMonitor(): void {
  workletNode?.disconnect();
  micStream?.getTracks().forEach((t) => t.stop());
  void audioCtx?.close();
  workletNode = null;
  micStream = null;
  audioCtx = null;
  isMonitoring = false;
  for (const fo of processor.flush()) ingestCommittedFrame(fo);
  if (currentPage === "monitor") renderMonitorPage(document.getElementById("page-root")!);
}

async function renderHistoryPage(root: HTMLElement): Promise<void> {
  const rows = await getAllDailySummaries();
  const baseline = computeRollingBaseline(rows);
  const latest = rows[rows.length - 1];
  const flags = latest ? flagUnusualDay(latest, baseline, settings.zScoreThreshold) : [];

  root.innerHTML = `
    <section class="card">
      <h2>History & Personal Baseline</h2>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-bottom:1rem;">
        <button id="btn-export-csv" class="btn">Export CSV</button>
        <button id="btn-export-pdf" class="btn btn-secondary">Download Weekly PDF</button>
        <button id="btn-delete-all" class="btn btn-danger">Delete All Data</button>
      </div>
      ${
        flags.length > 0
          ? `<div class="alert alert-warn">${flags.map((f) => f.reason).join("<br/>")}</div>`
          : `<p style="color:var(--muted);">Rolling baseline (${baseline.daysCount} days): EWMA Dt = ${(baseline.ewmaDt / 60).toFixed(1)} min, EWMA Pv = ${baseline.ewmaPv.toFixed(1)}%.</p>`
      }
      <div class="chart-row">
        <div><canvas id="chart-weekly"></canvas></div>
        <div>
          <canvas id="chart-fatigue"></canvas>
          <p style="font-size:0.8rem; color:var(--muted);">Fatigue ratings (1–5) are self-reported and exploratory only.</p>
        </div>
      </div>
    </section>
    <section class="card">
      <h3>Log Today's Self-Reported Vocal Fatigue (1–5, Exploratory)</h3>
      <div style="display:flex; gap:0.5rem; align-items:center;">
        <select id="sel-fatigue" aria-label="Fatigue rating 1 to 5">
          <option value="1">1 — Fresh</option>
          <option value="2">2 — Mild</option>
          <option value="3">3 — Moderate</option>
          <option value="4">4 — Tired</option>
          <option value="5">5 — Strained</option>
        </select>
        <button id="btn-save-fatigue" class="btn">Save Rating</button>
      </div>
    </section>
  `;

  const wCtx = document.getElementById("chart-weekly") as HTMLCanvasElement;
  const fCtx = document.getElementById("chart-fatigue") as HTMLCanvasElement;
  weeklyChart?.destroy();
  fatigueChart?.destroy();

  const last7 = rows.slice(-7);
  weeklyChart = new Chart(wCtx, {
    type: "bar",
    data: {
      labels: last7.map((r) => r.date),
      datasets: [{ label: "Time Dose Dt (min)", data: last7.map((r) => Number((r.dtSec / 60).toFixed(1))), backgroundColor: "#0f4c5c" }],
    },
  });

  const rated = rows.filter((r) => r.fatigueRating !== undefined);
  fatigueChart = new Chart(fCtx, {
    type: "scatter",
    data: {
      datasets: [
        {
          label: "Self-Reported Fatigue vs Dt (min)",
          data: rated.map((r) => ({ x: r.dtSec / 60, y: r.fatigueRating! })),
          backgroundColor: "#e36414",
        },
      ],
    },
    options: { scales: { y: { min: 1, max: 5 } } },
  });

  document.getElementById("btn-export-csv")!.addEventListener("click", () => {
    const csv = exportSummariesCsv(rows);
    const blob = new Blob([csv], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vocaldose-history.csv";
    a.click();
  });

  document.getElementById("btn-export-pdf")!.addEventListener("click", () => {
    exportWeeklyPdfReport(rows);
  });

  document.getElementById("btn-delete-all")!.addEventListener("click", async () => {
    await deleteAllLocalData();
    processor.reset();
    await renderHistoryPage(root);
  });

  document.getElementById("btn-save-fatigue")!.addEventListener("click", async () => {
    const rating = Number((document.getElementById("sel-fatigue") as HTMLSelectElement).value);
    const today = todayDateStr();
    const existing = rows.find((r) => r.date === today) || {
      date: today,
      dtSec: processor.getSummary().dtSec,
      pvPct: processor.getSummary().pvPct,
      dcCycles: processor.getSummary().dcCycles,
      meanF0Hz: processor.getSummary().meanF0Hz,
      relativeLevelProxyMeanDb: processor.getSummary().relativeLevelProxyMeanDb,
      longestContinuousVoicingSec: processor.getSummary().longestContinuousVoicingSec,
      restGapsCount: processor.getSummary().restGapsCount,
      excludedEventsTotal: 0,
    };
    existing.fatigueRating = rating;
    await saveDailySummary(existing);
    await renderHistoryPage(root);
  });
}

async function renderCoachPage(root: HTMLElement): Promise<void> {
  const history = await getAllDailySummaries();
  const payload = buildCoachPayload(history);

  if (!settings.aiCoachEnabled) {
    root.innerHTML = `
      <section class="card">
        <h2>AI Voice Coach (Off by Default)</h2>
        <p>The AI Voice Coach is currently <strong>disabled</strong>. When enabled, ONLY validated numeric summaries (no audio, no transcripts, no identifiers) are sent to <code>/api/coach</code>.</p>
        <p><strong>Consent:</strong> By enabling AI Coach, you acknowledge that responses are <em>AI-generated, not medical advice</em>.</p>
        <button id="btn-enable-coach" class="btn">Enable AI Coach</button>
      </section>
    `;
    document.getElementById("btn-enable-coach")!.addEventListener("click", async () => {
      settings.aiCoachEnabled = true;
      await saveSettings(settings);
      await renderCoachPage(root);
    });
    return;
  }

  root.innerHTML = `
    <section class="card">
      <h2>AI Voice Coach <span style="font-size:0.85rem; color:var(--warn);">(AI-generated, not medical advice)</span></h2>
      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.75rem;">
        <button id="btn-show-json" class="btn btn-secondary">Inspect Exact JSON Payload</button>
        <button id="btn-get-coach" class="btn">Get Voice-Wellness Summary</button>
      </div>
      <pre id="coach-json-box" class="json-preview hidden">${JSON.stringify(payload, null, 2)}</pre>

      <div style="margin-top:0.75rem; display:flex; gap:0.5rem;">
        <input id="coach-question" type="text" placeholder="Ask about your voice numbers..." style="flex:1; padding:0.5rem;" aria-label="Ask about my voice" />
        <button id="btn-ask-coach" class="btn btn-secondary">Ask</button>
      </div>
    </section>

    <section class="card">
      <h3>App's Computed Numbers (Side-by-Side)</h3>
      <p>Dt: <strong>${(payload.dtSec / 60).toFixed(1)} min</strong> | Pv: <strong>${payload.pvPct.toFixed(1)}%</strong> | Dc: <strong>${payload.dcCycles.toFixed(0)} cycles</strong> | Mean F0: <strong>${payload.f0Stats.meanHz} Hz</strong></p>
      <div id="coach-output" style="margin-top:0.75rem;"></div>
    </section>
  `;

  document.getElementById("btn-show-json")!.addEventListener("click", () => {
    document.getElementById("coach-json-box")!.classList.toggle("hidden");
  });

  const runCoach = async (q?: string) => {
    const outEl = document.getElementById("coach-output")!;
    outEl.textContent = "Generating wellness feedback...";
    const p = buildCoachPayload(history, q);
    const { response, source } = await requestCoachAdvice(p);
    outEl.innerHTML = `
      <div class="alert alert-ok">
        <strong>AI-generated, not medical advice</strong> (source: ${source})<br/>
        <p>${response.summary}</p>
        <ul>${response.observations.map((o) => `<li>${o}</li>`).join("")}</ul>
        <ul>${response.suggestions.map((s) => `<li>${s}</li>`).join("")}</ul>
        <p><em>${response.caution}</em></p>
      </div>
    `;
  };

  document.getElementById("btn-get-coach")!.addEventListener("click", () => void runCoach());
  document.getElementById("btn-ask-coach")!.addEventListener("click", () => {
    const q = (document.getElementById("coach-question") as HTMLInputElement).value.trim();
    if (q) void runCoach(q);
  });
}

function renderAboutPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2>About & Signal Processing Method</h2>
      <ul>
        <li><strong>Capture:</strong> <code>getUserMedia</code> with <code>echoCancellation=false</code>, <code>noiseSuppression=false</code>, <code>autoGainControl=false</code>, resampled to 16 kHz, 25 ms frames (400 samples), 10 ms hop (160 samples).</li>
        <li><strong>Pitch (YIN):</strong> Difference function + cumulative mean normalized difference (threshold 0.15), band 70–400 Hz, parabolic vertex refinement.</li>
        <li><strong>Streaming Voicing Gate:</strong> Adaptive noise-floor tracker + YIN confidence (1 - d') &ge; 0.85 + minimum-duration filter (default 3 frames = 30 ms).</li>
        <li><strong>Doses:</strong> Time dose <code>Dt = sum(v * hop)</code>, Percent phonation <code>Pv = 100 * Dt / T_total</code>, Cycle dose <code>Dc = sum(v * F0 * hop)</code>, and an uncalibrated relative level proxy in dBFS.</li>
      </ul>
    </section>
  `;
}

function renderPrivacyPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2>Privacy Architecture</h2>
      <ul>
        <li><strong>Stays on Device:</strong> Raw microphone audio, waveforms, FFT/mel features, frame-level F0/energy, and IndexedDB history.</li>
        <li><strong>Sent to API (ONLY when AI Coach is explicitly enabled):</strong> Validated numeric daily summary JSON (Dt, Pv, Dc, F0 stats, level proxy stats, rest gaps, excluded event counts, 7-day numeric history). Never audio, transcripts, or user identifiers.</li>
      </ul>
    </section>
  `;
}

function renderLimitationsPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2>Known Limitations</h2>
      <ul>
        <li>Microphone level is an <strong>uncalibrated relative level proxy (dBFS)</strong>, not calibrated SPL (dB) or distance dose in meters.</li>
        <li>In low-SNR noise (&le; 10 dB), periodicity-based voicing detection can under-estimate true phonation time (see <code>vocaldose-eval</code> benchmark results).</li>
        <li>Not a medical device and cannot diagnose vocal fold pathology.</li>
      </ul>
    </section>
  `;
}

function renderSettingsPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card">
      <h2>Settings</h2>
      <div style="display:grid; gap:0.75rem; max-width:460px;">
        <label>Coach Language:
          <select id="set-lang">
            <option value="en" ${settings.language === "en" ? "selected" : ""}>English</option>
            <option value="kn" ${settings.language === "kn" ? "selected" : ""}>Kannada</option>
            <option value="hi" ${settings.language === "hi" ? "selected" : ""}>Hindi</option>
          </select>
        </label>
        <label>Daily Limit Metric:
          <select id="set-metric">
            <option value="dtSec" ${settings.limitMetric === "dtSec" ? "selected" : ""}>Time Dose Dt (seconds)</option>
            <option value="dcCycles" ${settings.limitMetric === "dcCycles" ? "selected" : ""}>Cycle Dose Dc (cycles)</option>
          </select>
        </label>
        <label>Daily Limit Value (default 3600s is an unvalidated example):
          <input id="set-limit" type="number" value="${settings.limitValue}" />
        </label>
        <label>Continuous Voicing Rest Reminder (seconds):
          <input id="set-rest" type="number" value="${settings.restReminderSec}" />
        </label>
        <label>Min Voiced Duration (frames, 10 ms/frame):
          <input id="set-mindur" type="number" min="1" max="20" value="${settings.minDurationFrames}" />
        </label>
        <label>
          <input id="set-ai" type="checkbox" ${settings.aiCoachEnabled ? "checked" : ""} />
          Enable AI Voice Coach (off by default)
        </label>
        <button id="btn-save-settings" class="btn">Save Settings</button>
      </div>
    </section>
  `;

  document.getElementById("btn-save-settings")!.addEventListener("click", async () => {
    settings.language = (document.getElementById("set-lang") as HTMLSelectElement).value as CoachLanguage;
    settings.limitMetric = (document.getElementById("set-metric") as HTMLSelectElement).value as "dtSec" | "dcCycles";
    settings.limitValue = Number((document.getElementById("set-limit") as HTMLInputElement).value);
    settings.restReminderSec = Number((document.getElementById("set-rest") as HTMLInputElement).value);
    settings.minDurationFrames = Number((document.getElementById("set-mindur") as HTMLInputElement).value);
    settings.aiCoachEnabled = (document.getElementById("set-ai") as HTMLInputElement).checked;
    await saveSettings(settings);
    processor = new StreamingVocalDoseProcessor({ minDurationFrames: settings.minDurationFrames });
    alert("Settings saved locally.");
  });
}

async function bootstrap(): Promise<void> {
  settings = await loadSettings();
  processor = new StreamingVocalDoseProcessor({ minDurationFrames: settings.minDurationFrames });
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  renderShell();
  await renderPage();
}

void bootstrap();
