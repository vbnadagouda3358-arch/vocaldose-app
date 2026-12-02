import "./styles.css";
import type { Chart as ChartType } from "chart.js";
import {
  computeRollingBaseline,
  flagUnusualDay,
  projectTimeToLimitSec,
  type DailyNumericSummary,
} from "./core/baseline/baseline";
import { requestCoachAdvice } from "./core/coach/client";
import type { CoachLanguage, CoachPayload, CoachResponse } from "./core/coach/schema";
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
import { renderLimitationsPage, renderMethodPage, renderPrivacyPage } from "./ui/articles";
import {
  createBarHistogramChart,
  createFatigueScatterChart,
  createWeeklyHistoryChart,
} from "./ui/charts";
import { hzToNoteName, iconSvg, renderSparklineSvg } from "./ui/icons";

type PageId = "monitor" | "history" | "coach" | "method" | "privacy" | "limitations" | "settings";

let settings: UserSettings = { ...DEFAULT_SETTINGS };
let currentPage: PageId = "monitor";
let themeMode: "light" | "dark" =
  window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";

let processor = new StreamingVocalDoseProcessor({
  minDurationFrames: settings.minDurationFrames,
  nearFieldGatingEnabled: settings.nearFieldGatingEnabled,
  nearFieldThresholdDb: settings.calibratedMinDb !== null ? settings.calibratedMinDb - 3.0 : null,
});
const classifier = new SoundEventClassifier();

function buildProcessor(): StreamingVocalDoseProcessor {
  return new StreamingVocalDoseProcessor({
    minDurationFrames: settings.minDurationFrames,
    nearFieldGatingEnabled: settings.nearFieldGatingEnabled,
    nearFieldThresholdDb: settings.calibratedMinDb !== null ? settings.calibratedMinDb - 3.0 : null,
  });
}

function classifierChipText(): string {
  const st = classifier.getState();
  if (st === "loaded") return "Classifier: Loaded";
  if (st === "loading") return "Classifier: Loading...";
  if (st === "failed") return "Classifier: Failed (DSP-only)";
  return "Classifier: Not installed (DSP-only)";
}

let isMonitoring = false;
let isDemoMode = false;
let hasStartedOnce = false;
let audioCtx: AudioContext | null = null;
let micStream: MediaStream | null = null;
let workletNode: AudioWorkletNode | null = null;

// Rolling UI state
const f0HistBins = new Array(17).fill(0);
const lvlHistBins = new Array(14).fill(0);
const sparkDt: number[] = [];
const sparkPv: number[] = [];
const sparkDc: number[] = [];
const sparkExcl: number[] = [];
const sparkNf: number[] = [];
const timelineBlocks: Array<{ kind: "unvoiced" | SoundEventClass }> = [];
let latestWave: Float32Array = new Float32Array(200);
let latestF0 = 0;
let latestEnergyDb = -65;
let isCurrentlyVoiced = false;
let currentContinuousSec = 0;
let alert80Shown = false;
let alert100Shown = false;
let restAlertShown = false;

let f0HistChart: ChartType | null = null;
let lvlHistChart: ChartType | null = null;
let weeklyChart: ChartType | null = null;
let fatigueChart: ChartType | null = null;

const coachChatHistory: Array<{ role: "user" | "coach"; text?: string; res?: CoachResponse; source?: string }> = [];

function applyTheme(): void {
  document.documentElement.setAttribute("data-theme", themeMode);
}

function todayDateStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function showToast(msg: string, level: "info" | "warn" | "danger" = "info"): void {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.setAttribute("role", "status");
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}

function buildCoachPayload(history: DailyNumericSummary[], question?: string): CoachPayload {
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
    userLimit: { metric: settings.limitMetric, value: settings.limitValue },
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
  const navItems: Array<{ id: PageId; label: string; icon: Parameters<typeof iconSvg>[0] }> = [
    { id: "monitor", label: "Monitor", icon: "mic" },
    { id: "history", label: "History", icon: "history" },
    { id: "coach", label: "AI Coach", icon: "coach" },
    { id: "method", label: "Method", icon: "book" },
    { id: "privacy", label: "Privacy", icon: "shield" },
    { id: "limitations", label: "Limitations", icon: "alert" },
    { id: "settings", label: "Settings", icon: "settings" },
  ];

  app.innerHTML = `
    <div id="toast-stack" class="toast-stack" aria-live="polite"></div>
    <div class="app-shell">
      <aside class="sidebar" aria-label="Primary navigation">
        <div class="brand-lockup">
          <img src="/icon.svg" width="32" height="32" alt="VocalDose logo" />
          <span class="brand-title">VocalDose</span>
        </div>
        <nav class="nav-list">
          ${navItems
            .map(
              (n) => `
            <button type="button" class="nav-btn" data-page="${n.id}" ${
                currentPage === n.id ? 'aria-current="page"' : ""
              }>
              ${iconSvg(n.icon, 18)}
              <span>${n.label}</span>
            </button>`
            )
            .join("")}
        </nav>
        <div class="sidebar-footer">
          <button type="button" id="btn-theme-desktop" class="theme-toggle" aria-label="Toggle light or dark theme">
            <span>${themeMode === "dark" ? "Dark Mode" : "Light Mode"}</span>
            ${iconSvg(themeMode === "dark" ? "moon" : "sun", 16)}
          </button>
        </div>
      </aside>

      <div class="workspace">
        <header class="mobile-header">
          <div class="brand-lockup">
            <img src="/icon.svg" width="26" height="26" alt="VocalDose logo" />
            <span class="brand-title" style="font-size:1.05rem;">VocalDose</span>
          </div>
          <button type="button" id="btn-theme-mobile" class="btn btn-secondary" style="padding:0.4rem 0.65rem;" aria-label="Toggle theme">
            ${iconSvg(themeMode === "dark" ? "moon" : "sun", 16)}
          </button>
        </header>

        <main id="page-root" class="main-content"></main>

        <footer class="app-footer">
          VocalDose is a self-monitoring wellness tool, <strong>not a medical device</strong> and not a diagnosis. Raw audio never leaves your device.
        </footer>
      </div>
    </div>

    <nav class="bottom-nav" aria-label="Mobile navigation">
      ${navItems
        .map(
          (n) => `
        <button type="button" data-page="${n.id}" ${
            currentPage === n.id ? 'aria-current="page"' : ""
          }>
          ${iconSvg(n.icon, 18)}
          <span>${n.label}</span>
        </button>`
        )
        .join("")}
    </nav>
    <div id="onboarding-root"></div>
  `;

  app.querySelectorAll("[data-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentPage = btn.getAttribute("data-page") as PageId;
      renderShell();
      void renderPage();
    });
  });

  const toggleTheme = () => {
    themeMode = themeMode === "dark" ? "light" : "dark";
    applyTheme();
    renderShell();
    void renderPage();
  };
  document.getElementById("btn-theme-desktop")?.addEventListener("click", toggleTheme);
  document.getElementById("btn-theme-mobile")?.addEventListener("click", toggleTheme);
}

async function renderPage(): Promise<void> {
  const root = document.getElementById("page-root")!;
  if (currentPage === "monitor") await renderMonitorPage(root);
  else if (currentPage === "history") await renderHistoryPage(root);
  else if (currentPage === "coach") await renderCoachPage(root);
  else if (currentPage === "method") await renderMethodPage(root, classifier.getState());
  else if (currentPage === "privacy") renderPrivacyPage(root, classifier.getState());
  else if (currentPage === "limitations") await renderLimitationsPage(root);
  else if (currentPage === "settings") renderSettingsPage(root);
}

async function renderMonitorPage(root: HTMLElement): Promise<void> {
  const s = processor.getSummary();
  const curVal = settings.limitMetric === "dtSec" ? s.dtSec : s.dcCycles;
  const pct = settings.limitValue > 0 ? Math.min(100, (100 * curVal) / settings.limitValue) : 0;
  const circ = 2 * Math.PI * 74;
  const dashOffset = circ * (1 - pct / 100);

  root.innerHTML = `
    <section class="card hero-card">
      <span class="badge">${iconSvg("shield", 14)} Privacy: audio never leaves your device</span>
      <h2>Know your voice load before it tells you</h2>
      <p class="hero-sub">${
        isMonitoring
          ? "Live monitoring active. Speak naturally; voiced time and pitch are tracked locally."
          : isDemoMode
          ? "Demo (sample recording) — all numbers below come from the real DSP pipeline."
          : hasStartedOnce
          ? "Session paused. Press Start to resume or save today's summary."
          : "Press Start and speak, or try Demo Mode without a microphone."
      }</p>

      <button id="btn-round-start" type="button" class="btn-round-start ${isMonitoring ? "active" : ""}" aria-label="${
    isMonitoring ? "Stop monitoring" : "Start live monitoring"
  }">
        ${iconSvg("mic", 28)}
        <span>${isMonitoring ? "Stop" : "Start"}</span>
      </button>

      <div class="hero-actions">
        <button id="btn-demo-mode" type="button" class="btn btn-secondary">${iconSvg("play", 15)} Demo (sample recording)</button>
        <label class="btn btn-secondary" style="cursor:pointer;">
          ${iconSvg("upload", 15)} Analyze WAV File
          <input id="wav-file-input" type="file" accept=".wav,audio/wav" class="hidden" />
        </label>
        <button id="btn-open-onboarding" type="button" class="btn btn-secondary">3-Step Setup</button>
        <button id="btn-save-today" type="button" class="btn">Save Summary</button>
      </div>
      <div style="font-size:0.78rem; color:var(--muted);">
        Demo sample: 3.4 s · Source: PTDB-TUG Speaker M04 (<code>mic_M04_sa1.wav</code>) · Licence: ODbL v1.0 / DBCL
      </div>
    </section>

    <div class="status-chips" aria-label="Pipeline status">
      <span id="chip-listen" class="badge ${isMonitoring ? "badge-ok" : "badge-neutral"}">${
    isDemoMode ? "Demo (sample recording)" : isMonitoring ? "Listening" : "Idle"
  }</span>
      <span id="chip-voiced" class="badge ${isCurrentlyVoiced ? "badge-ok" : "badge-neutral"}">${
    isCurrentlyVoiced ? "Voiced" : "Unvoiced"
  }</span>
      <span id="chip-model" class="badge ${classifier.getState() === "loaded" ? "badge-ok" : "badge-neutral"}">${classifierChipText()}</span>
      <label class="badge badge-neutral" style="cursor:pointer;">
        <input id="chk-nearfield-ablation" type="checkbox" ${settings.nearFieldGatingEnabled ? "checked" : ""} ${
    settings.calibratedMinDb === null ? "disabled" : ""
  } />
        Near-field gating (heuristic)${settings.calibratedMinDb === null ? " — calibrate in Setup" : ""}
      </label>
    </div>

    <div class="monitor-top-grid">
      <section class="card ring-card" aria-label="Daily limit progress">
        <div class="ring-wrap">
          <svg width="180" height="180" viewBox="0 0 180 180" role="img" aria-label="Daily vocal dose progress ring">
            <circle cx="90" cy="90" r="74" fill="none" stroke="var(--surface-2)" stroke-width="14"/>
            <circle id="ring-progress" cx="90" cy="90" r="74" fill="none" stroke="${
              pct >= 100 ? "var(--danger)" : pct >= 80 ? "var(--warn)" : "var(--brand)"
            }" stroke-width="14" stroke-linecap="round" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}" transform="rotate(-90 90 90)"/>
          </svg>
          <div class="ring-center">
            <div id="ring-dt" class="ring-dt">${s.dtSec.toFixed(1)}s</div>
            <div id="ring-pct" class="ring-sub">${pct.toFixed(0)}% of limit*</div>
          </div>
        </div>
        <div id="m-eta" class="ring-sub" style="margin-top:0.5rem;">*Default limit is an unvalidated example</div>
      </section>

      <section class="card">
        <div class="f0-hero">
          <div>
            <div class="stat-label">Live Pitch (F0)</div>
            <div id="m-f0" class="f0-number">${latestF0 > 0 ? `${latestF0.toFixed(0)} Hz` : "— Hz"}</div>
            <div id="m-note" class="pitch-note">${latestF0 > 0 ? `Note ${hzToNoteName(latestF0)}` : "Waiting for speech"}</div>
          </div>
          <div style="flex:1; min-width:180px;">
            <div style="display:flex; justify-content:space-between; font-size:0.78rem; color:var(--muted); margin-bottom:0.3rem;">
              <span>Relative level proxy, uncalibrated</span>
              <span id="m-lvl">${latestEnergyDb.toFixed(1)} dBFS</span>
            </div>
            <div class="level-meter-track" role="meter" aria-valuemin="-70" aria-valuemax="0" aria-valuenow="${latestEnergyDb.toFixed(0)}">
              <div id="m-lvl-bar" class="level-meter-fill" style="width:${Math.max(0, Math.min(100, ((latestEnergyDb + 70) / 70) * 100)).toFixed(0)}%"></div>
            </div>
          </div>
        </div>
        <canvas id="wave-canvas" class="waveform-canvas" width="600" height="76" aria-label="Rolling waveform strip"></canvas>
        <div style="margin-top:0.75rem;">
          <div class="stat-label">Voiced & Event Activity Timeline</div>
          <div id="timeline-strip" class="timeline-strip" aria-label="Color-coded event timeline"></div>
          <div class="legend-row">
            <span><span class="legend-dot" style="background:var(--evt-speech)"></span>Speech</span>
            ${
              classifier.getState() === "loaded"
                ? `<span><span class="legend-dot" style="background:var(--evt-cough)"></span>Cough</span>
                   <span><span class="legend-dot" style="background:var(--evt-throat)"></span>Throat-clear</span>
                   <span><span class="legend-dot" style="background:var(--evt-laughter)"></span>Laughter</span>
                   <span><span class="legend-dot" style="background:var(--evt-clap)"></span>Clap</span>`
                : ""
            }
          </div>
        </div>
      </section>
    </div>

    <section class="stat-grid" aria-label="Session vocal metrics">
      <div class="stat-card">
        <div class="stat-label">Time Dose (Dt)</div>
        <div id="m-dt" class="stat-val">${s.dtSec.toFixed(1)} s</div>
        <div id="sp-dt">${renderSparklineSvg(sparkDt)}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Phonation (Pv)</div>
        <div id="m-pv" class="stat-val">${s.pvPct.toFixed(1)} %</div>
        <div id="sp-pv">${renderSparklineSvg(sparkPv)}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Cycle Dose (Dc)</div>
        <div id="m-dc" class="stat-val">${s.dcCycles.toFixed(0)}</div>
        <div id="sp-dc">${renderSparklineSvg(sparkDc, "var(--accent)")}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Excluded Events</div>
        <div id="m-excl" class="stat-val">${
          s.excludedEventCounts.cough +
          s.excludedEventCounts["throat-clear"] +
          s.excludedEventCounts.laughter +
          s.excludedEventCounts.clapping
        }</div>
        <div id="sp-excl">${renderSparklineSvg(sparkExcl, "var(--warn)")}</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Noise Floor (dBFS)</div>
        <div id="m-nf" class="stat-val">${s.noiseFloorDb.toFixed(1)}</div>
        <div id="sp-nf">${renderSparklineSvg(sparkNf, "var(--muted)")}</div>
      </div>
    </section>

    <section class="card">
      <h3>Pitch & Level Distributions</h3>
      <div class="charts-grid">
        <div>
          <div class="stat-label" style="margin-bottom:0.4rem;">F0 Histogram (Hz)</div>
          <div class="chart-box"><canvas id="chart-f0-hist"></canvas></div>
        </div>
        <div>
          <div class="stat-label" style="margin-bottom:0.4rem;">Relative Level Proxy, Uncalibrated (dBFS)</div>
          <div class="chart-box"><canvas id="chart-lvl-hist"></canvas></div>
        </div>
      </div>
    </section>
  `;

  drawTimelineStrip();
  drawWaveform();

  const f0Canvas = document.getElementById("chart-f0-hist") as HTMLCanvasElement | null;
  const lvlCanvas = document.getElementById("chart-lvl-hist") as HTMLCanvasElement | null;
  if (f0Canvas && lvlCanvas) {
    f0HistChart?.destroy();
    lvlHistChart?.destroy();
    f0HistChart = await createBarHistogramChart(
      f0Canvas,
      f0HistBins.map((_, i) => `${70 + i * 20}`),
      f0HistBins,
      "F0 (Hz)",
      "--brand"
    );
    lvlHistChart = await createBarHistogramChart(
      lvlCanvas,
      lvlHistBins.map((_, i) => `${-65 + i * 5}`),
      lvlHistBins,
      "Relative Level (dBFS)",
      "--accent"
    );
  }

  document.getElementById("btn-round-start")?.addEventListener("click", () => {
    if (isMonitoring) stopLiveMonitor();
    else void startLiveMonitor();
  });

  document.getElementById("btn-demo-mode")?.addEventListener("click", () => {
    void runDemoRecording();
  });

  document.getElementById("btn-open-onboarding")?.addEventListener("click", () => {
    openOnboardingModal(1);
  });

  document.getElementById("btn-save-today")?.addEventListener("click", async () => {
    const sum = processor.getSummary();
    const excl =
      sum.excludedEventCounts.cough +
      sum.excludedEventCounts["throat-clear"] +
      sum.excludedEventCounts.laughter +
      sum.excludedEventCounts.clapping;
    await saveDailySummary({
      date: todayDateStr(),
      dtSec: sum.dtSec,
      pvPct: sum.pvPct,
      dcCycles: sum.dcCycles,
      meanF0Hz: sum.meanF0Hz,
      relativeLevelProxyMeanDb: sum.relativeLevelProxyMeanDb,
      longestContinuousVoicingSec: sum.longestContinuousVoicingSec,
      restGapsCount: sum.restGapsCount,
      excludedEventsTotal: excl,
    });
    showToast(`Saved numeric summary for ${todayDateStr()} to IndexedDB.`);
  });

  document.getElementById("wav-file-input")?.addEventListener("change", async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    await processWavArrayBuffer(buf, false, file.name);
  });

  document.getElementById("chk-nearfield-ablation")?.addEventListener("change", async (e) => {
    settings.nearFieldGatingEnabled = (e.target as HTMLInputElement).checked;
    processor = buildProcessor();
    await saveSettings(settings);
    showToast(
      settings.nearFieldGatingEnabled
        ? "Near-field gating (heuristic) enabled: reduces counting of distant voices; not speaker verification."
        : "Near-field gating (heuristic) disabled."
    );
  });
}

async function processWavArrayBuffer(buf: ArrayBuffer, demo: boolean, label: string): Promise<void> {
  const decoded = decodeWavBuffer(buf);
  const resampled = resampleLinear(decoded.samples, decoded.sampleRate, 16000);
  processor.reset();
  classifier.reset();
  f0HistBins.fill(0);
  lvlHistBins.fill(0);
  timelineBlocks.length = 0;
  sparkDt.length = 0;
  sparkPv.length = 0;
  sparkDc.length = 0;
  sparkExcl.length = 0;
  sparkNf.length = 0;
  hasStartedOnce = true;
  isDemoMode = demo;

  const frameLen = 400;
  const hopLen = 160;
  for (let i = 0; i + frameLen <= resampled.length; i += hopLen) {
    const frame = resampled.subarray(i, i + frameLen);
    latestWave = frame.slice(0, 200);
    const { eventClass } = classifier.pushFrame(frame);
    const out = processor.processFrame(frame, eventClass, settings.mlClassifierEnabled);
    for (const fo of out) ingestCommittedFrame(fo);
  }
  for (const fo of processor.flush()) ingestCommittedFrame(fo);

  showToast(
    demo
      ? `Demo (sample recording): analyzed ${(resampled.length / 16000).toFixed(1)}s via real DSP pipeline.`
      : `Analyzed ${label} (${(resampled.length / 16000).toFixed(1)}s) offline.`
  );
  await renderMonitorPage(document.getElementById("page-root")!);
}

async function runDemoRecording(): Promise<void> {
  try {
    const res = await fetch("/demo/sample_speech.wav");
    if (!res.ok) throw new Error("Demo file missing");
    const buf = await res.arrayBuffer();
    await processWavArrayBuffer(buf, true, "sample_speech.wav");
  } catch {
    showToast("Could not load /demo/sample_speech.wav.", "danger");
  }
}

function ingestCommittedFrame(fo: FrameOutput): void {
  latestEnergyDb = fo.energyDb;
  isCurrentlyVoiced = fo.voiced;
  if (fo.voiced) {
    latestF0 = fo.f0Hz;
    currentContinuousSec += DEFAULT_DSP_CONFIG.hopMs / 1000.0;
    const f0Bin = Math.min(f0HistBins.length - 1, Math.max(0, Math.floor((fo.f0Hz - 70) / 20)));
    f0HistBins[f0Bin]++;
    const lvlBin = Math.min(lvlHistBins.length - 1, Math.max(0, Math.floor((fo.energyDb + 65) / 5)));
    lvlHistBins[lvlBin]++;
  } else {
    latestF0 = 0;
    currentContinuousSec = 0;
    restAlertShown = false;
  }

  if (fo.frameIndex % 5 === 0) {
    timelineBlocks.push({
      kind: fo.excludedByEvent ? fo.eventClass : fo.voiced ? "speech" : "unvoiced",
    });
    if (timelineBlocks.length > 150) timelineBlocks.shift();
  }

  if (fo.frameIndex % 20 === 0) {
    const s = processor.getSummary();
    const excl =
      s.excludedEventCounts.cough +
      s.excludedEventCounts["throat-clear"] +
      s.excludedEventCounts.laughter +
      s.excludedEventCounts.clapping;
    sparkDt.push(s.dtSec);
    sparkPv.push(s.pvPct);
    sparkDc.push(s.dcCycles);
    sparkExcl.push(excl);
    sparkNf.push(s.noiseFloorDb);
    if (sparkDt.length > 24) {
      sparkDt.shift();
      sparkPv.shift();
      sparkDc.shift();
      sparkExcl.shift();
      sparkNf.shift();
    }

    const curVal = settings.limitMetric === "dtSec" ? s.dtSec : s.dcCycles;
    const pct = settings.limitValue > 0 ? (100 * curVal) / settings.limitValue : 0;
    if (pct >= 80 && !alert80Shown) {
      alert80Shown = true;
      showToast("You have reached 80% of your personal daily voice limit.", "warn");
    }
    if (pct >= 100 && !alert100Shown) {
      alert100Shown = true;
      showToast("You have reached 100% of your personal daily voice limit.", "danger");
    }
  }

  if (currentContinuousSec >= settings.restReminderSec && !restAlertShown) {
    restAlertShown = true;
    showToast(`Continuous voicing reached ${settings.restReminderSec}s — consider a brief vocal rest.`, "warn");
  }
}

function drawTimelineStrip(): void {
  const el = document.getElementById("timeline-strip");
  if (!el) return;
  const colorMap: Record<string, string> = {
    speech: "var(--evt-speech)",
    cough: "var(--evt-cough)",
    "throat-clear": "var(--evt-throat)",
    laughter: "var(--evt-laughter)",
    clapping: "var(--evt-clap)",
    other: "var(--evt-other)",
    unvoiced: "transparent",
  };
  el.innerHTML = timelineBlocks
    .map((b) => `<div class="timeline-seg" style="background:${colorMap[b.kind] || "transparent"}"></div>`)
    .join("");
}

function drawWaveform(): void {
  const canvas = document.getElementById("wave-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  const stroke = getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() || "#0d5c63";
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < latestWave.length; i++) {
    const x = (i / (latestWave.length - 1)) * w;
    const y = h / 2 - latestWave[i] * (h * 0.9);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

function updateLiveMonitorNodes(): void {
  if (currentPage !== "monitor") return;
  const s = processor.getSummary();
  const excl =
    s.excludedEventCounts.cough +
    s.excludedEventCounts["throat-clear"] +
    s.excludedEventCounts.laughter +
    s.excludedEventCounts.clapping;
  const curVal = settings.limitMetric === "dtSec" ? s.dtSec : s.dcCycles;
  const pct = settings.limitValue > 0 ? Math.min(100, (100 * curVal) / settings.limitValue) : 0;

  const setTxt = (id: string, txt: string) => {
    const node = document.getElementById(id);
    if (node) node.textContent = txt;
  };
  setTxt("ring-dt", `${s.dtSec.toFixed(1)}s`);
  setTxt("ring-pct", `${pct.toFixed(0)}% of limit*`);
  setTxt("m-f0", latestF0 > 0 ? `${latestF0.toFixed(0)} Hz` : "— Hz");
  setTxt("m-note", latestF0 > 0 ? `Note ${hzToNoteName(latestF0)}` : "Waiting for speech");
  setTxt("m-lvl", `${latestEnergyDb.toFixed(1)} dBFS`);
  setTxt("m-dt", `${s.dtSec.toFixed(1)} s`);
  setTxt("m-pv", `${s.pvPct.toFixed(1)} %`);
  setTxt("m-dc", `${s.dcCycles.toFixed(0)}`);
  setTxt("m-excl", `${excl}`);
  setTxt("m-nf", `${s.noiseFloorDb.toFixed(1)}`);

  const bar = document.getElementById("m-lvl-bar");
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, ((latestEnergyDb + 70) / 70) * 100)).toFixed(0)}%`;

  const ring = document.getElementById("ring-progress");
  if (ring) {
    const circ = 2 * Math.PI * 74;
    ring.setAttribute("stroke-dashoffset", (circ * (1 - pct / 100)).toFixed(1));
  }

  const eta = projectTimeToLimitSec(curVal, settings.limitValue, s.totalTimeSec);
  if (eta !== null) {
    setTxt("m-eta", eta === 0 ? "Daily limit reached (100%)" : `Projected time to limit: ${(eta / 60).toFixed(1)} min`);
  }

  drawTimelineStrip();
  drawWaveform();
  f0HistChart?.update("none");
  lvlHistChart?.update("none");
}

async function startLiveMonitor(): Promise<void> {
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch {
    showToast("Microphone permission denied or unavailable. Use Demo Mode or WAV File Mode.", "danger");
    return;
  }

  await classifier.load();
  classifier.setEnabled(settings.mlClassifierEnabled);

  audioCtx = new AudioContext();
  await audioCtx.audioWorklet.addModule("/vocaldose-worklet.js");
  const src = audioCtx.createMediaStreamSource(micStream);
  workletNode = new AudioWorkletNode(audioCtx, "vocaldose-capture");

  let uiTick = 0;
  workletNode.port.onmessage = (ev) => {
    if (ev.data?.type !== "frame") return;
    const frame = ev.data.frame as Float32Array;
    latestWave = frame.slice(0, 200);
    const { eventClass } = classifier.pushFrame(frame);
    const committed = processor.processFrame(frame, eventClass as SoundEventClass, settings.mlClassifierEnabled);
    for (const fo of committed) ingestCommittedFrame(fo);
    uiTick++;
    if (uiTick % 8 === 0) updateLiveMonitorNodes();
  };

  src.connect(workletNode);
  workletNode.connect(audioCtx.destination);
  isMonitoring = true;
  isDemoMode = false;
  hasStartedOnce = true;
  if (currentPage === "monitor") await renderMonitorPage(document.getElementById("page-root")!);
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
  if (currentPage === "monitor") void renderMonitorPage(document.getElementById("page-root")!);
}

async function renderHistoryPage(root: HTMLElement): Promise<void> {
  const rows = await getAllDailySummaries();
  const baseline = computeRollingBaseline(rows);
  const latest = rows[rows.length - 1];
  const flags = latest ? flagUnusualDay(latest, baseline, settings.zScoreThreshold) : [];

  // Align 28-day heatmap to Monday-Sunday columns
  const today = new Date();
  const dayOfWeekMon0 = (today.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const totalCells = 21 + dayOfWeekMon0 + 1;
  const startOffset = totalCells - 1;
  const heatCells = Array.from({ length: totalCells }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (startOffset - i));
    const key = d.toISOString().slice(0, 10);
    const match = rows.find((r) => r.date === key);
    const mins = match ? match.dtSec / 60 : 0;
    const bg = !match
      ? "var(--surface-2)"
      : mins >= 60
      ? "rgba(13, 92, 99, 0.92)"
      : mins >= 30
      ? "rgba(13, 92, 99, 0.68)"
      : mins >= 15
      ? "rgba(13, 92, 99, 0.45)"
      : "rgba(13, 92, 99, 0.24)";
    return `<div class="heat-cell" style="background:${bg}" title="${key}: ${mins.toFixed(1)} min"><span>${d.getDate()}</span></div>`;
  }).join("");

  root.innerHTML = `
    <section class="card">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem; margin-bottom:0.75rem;">
        <div>
          <h2>History &amp; Personal Baseline</h2>
          <p style="margin:0; color:var(--muted); font-size:0.88rem;">${
            rows.length === 0
              ? "No saved sessions yet. Run a live session or Demo Mode on Monitor and click Save Summary."
              : `Rolling baseline (${baseline.daysCount} days): EWMA Dt ${(baseline.ewmaDt / 60).toFixed(1)} min, Pv ${baseline.ewmaPv.toFixed(1)}%`
          }</p>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:0.5rem;">
          <button id="btn-export-csv" class="btn btn-secondary" ${rows.length === 0 ? "disabled" : ""}>Export CSV</button>
          <button id="btn-export-pdf" class="btn btn-secondary" ${rows.length === 0 ? "disabled" : ""}>Weekly PDF</button>
          <button id="btn-delete-all" class="btn btn-danger">Delete All Data</button>
        </div>
      </div>
      ${flags.length > 0 ? `<div class="badge badge-warn" style="margin-bottom:0.75rem;">${flags.map((f) => f.reason).join(" ")}</div>` : ""}
      ${
        rows.length === 0
          ? `<div class="chat-bubble" style="text-align:center; color:var(--muted);">No data yet — charts will appear once you save your first session.</div>`
          : `<div class="charts-grid">
              <div>
                <div class="stat-label" style="margin-bottom:0.4rem;">Weekly Time Dose vs Baseline</div>
                <div class="chart-box"><canvas id="chart-weekly"></canvas></div>
              </div>
              <div>
                <div class="stat-label" style="margin-bottom:0.4rem;">Fatigue vs Dose (Self-Reported &amp; Exploratory)</div>
                <div class="chart-box"><canvas id="chart-fatigue"></canvas></div>
              </div>
            </div>`
      }
    </section>

    <section class="card">
      <h3>4-Week Load Heatmap</h3>
      <div class="heatmap-wrap">
        <div class="heatmap-weekdays" aria-hidden="true">
          <span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>
        </div>
        <div class="heatmap-grid" aria-label="4-week vocal load calendar heatmap">${heatCells}</div>
        <div class="heatmap-legend" aria-label="Heatmap intensity legend">
          <span>Less</span>
          <span class="heatmap-legend-swatch" style="background:var(--surface-2)" title="0 min"></span>
          <span class="heatmap-legend-swatch" style="background:rgba(13,92,99,0.24)" title="<15 min"></span>
          <span class="heatmap-legend-swatch" style="background:rgba(13,92,99,0.45)" title="15-30 min"></span>
          <span class="heatmap-legend-swatch" style="background:rgba(13,92,99,0.68)" title="30-60 min"></span>
          <span class="heatmap-legend-swatch" style="background:rgba(13,92,99,0.92)" title="60+ min"></span>
          <span>More</span>
        </div>
      </div>
    </section>

    <section class="card">
      <h3>Daily Fatigue Self-Rating (1–5, Exploratory)</h3>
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

  if (rows.length > 0) {
    const wCanvas = document.getElementById("chart-weekly") as HTMLCanvasElement;
    const fCanvas = document.getElementById("chart-fatigue") as HTMLCanvasElement;
    weeklyChart?.destroy();
    fatigueChart?.destroy();

    const last7 = rows.slice(-7);
    weeklyChart = await createWeeklyHistoryChart(
      wCanvas,
      last7.map((r) => r.date.slice(5)),
      last7.map((r) => Number((r.dtSec / 60).toFixed(1))),
      baseline.ewmaDt / 60
    );
    fatigueChart = await createFatigueScatterChart(
      fCanvas,
      rows.filter((r) => r.fatigueRating !== undefined).map((r) => ({ x: Number((r.dtSec / 60).toFixed(1)), y: r.fatigueRating! }))
    );
  }

  document.getElementById("btn-export-csv")?.addEventListener("click", () => {
    const csv = exportSummariesCsv(rows);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "vocaldose-history.csv";
    a.click();
  });
  document.getElementById("btn-export-pdf")?.addEventListener("click", () => exportWeeklyPdfReport(rows));
  document.getElementById("btn-delete-all")?.addEventListener("click", async () => {
    await deleteAllLocalData();
    processor.reset();
    showToast("All local IndexedDB data deleted.");
    await renderHistoryPage(root);
  });
  document.getElementById("btn-save-fatigue")?.addEventListener("click", async () => {
    const rating = Number((document.getElementById("sel-fatigue") as HTMLSelectElement).value);
    const today = todayDateStr();
    const sum = processor.getSummary();
    const existing = rows.find((r) => r.date === today) || {
      date: today,
      dtSec: sum.dtSec,
      pvPct: sum.pvPct,
      dcCycles: sum.dcCycles,
      meanF0Hz: sum.meanF0Hz,
      relativeLevelProxyMeanDb: sum.relativeLevelProxyMeanDb,
      longestContinuousVoicingSec: sum.longestContinuousVoicingSec,
      restGapsCount: sum.restGapsCount,
      excludedEventsTotal: 0,
    };
    existing.fatigueRating = rating;
    await saveDailySummary(existing);
    showToast("Saved exploratory fatigue rating.");
    await renderHistoryPage(root);
  });
}

async function renderCoachPage(root: HTMLElement): Promise<void> {
  const history = await getAllDailySummaries();
  const payload = buildCoachPayload(history);

  if (!settings.aiCoachEnabled) {
    root.innerHTML = `
      <section class="card">
        <span class="badge badge-warn">AI Coach is OFF by default</span>
        <h2 style="margin-top:0.65rem;">Voice Wellness Coach</h2>
        <p>When enabled, only validated numeric summaries (never audio, transcripts, or identifiers) are sent to <code>/api/coach</code>. You can inspect the exact JSON payload before sending.</p>
        <pre class="json-preview">${JSON.stringify(payload, null, 2)}</pre>
        <button id="btn-enable-coach" type="button" class="btn">I Consent — Enable AI Coach</button>
      </section>
    `;
    document.getElementById("btn-enable-coach")?.addEventListener("click", async () => {
      settings.aiCoachEnabled = true;
      await saveSettings(settings);
      await renderCoachPage(root);
    });
    return;
  }

  root.innerHTML = `
    <section class="card">
      <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;">
        <h2>AI Voice Coach</h2>
        <span class="badge badge-warn">AI-generated, not medical advice</span>
      </div>
      <p style="font-size:0.88rem; color:var(--muted);">App numbers: Dt <strong>${(payload.dtSec / 60).toFixed(1)} min</strong> · Pv <strong>${payload.pvPct.toFixed(1)}%</strong> · Dc <strong>${payload.dcCycles.toFixed(0)}</strong> · Mean F0 <strong>${payload.f0Stats.meanHz} Hz</strong></p>
      <div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
        <button id="btn-get-coach" type="button" class="btn">Generate Wellness Summary</button>
        <button id="btn-show-json" type="button" class="btn btn-secondary">Inspect Exact JSON Payload</button>
      </div>
      <pre id="coach-json-box" class="json-preview hidden">${JSON.stringify(payload, null, 2)}</pre>

      <div id="coach-chat-log" style="margin-top:1rem;">
        ${coachChatHistory
          .map((item) =>
            item.role === "user"
              ? `<div class="chat-bubble user">${item.text}</div>`
              : item.res
              ? `<div class="coach-cards">
                  <div class="card"><h4>Summary</h4><p>${item.res.summary}</p></div>
                  <div class="card"><h4>Observations</h4><ul>${item.res.observations.map((o) => `<li>${o}</li>`).join("")}</ul></div>
                  <div class="card"><h4>Suggestions</h4><ul>${item.res.suggestions.map((s) => `<li>${s}</li>`).join("")}</ul></div>
                  <div class="card"><h4>Caution (${item.source})</h4><p>${item.res.caution}</p></div>
                </div>`
              : ""
          )
          .join("")}
      </div>

      <div style="display:flex; gap:0.5rem; margin-top:0.75rem;">
        <input id="coach-question" type="text" placeholder="Ask about your voice numbers..." style="flex:1; padding:0.6rem; border-radius:var(--radius-sm); border:1px solid var(--border); background:var(--surface-2); color:var(--text);" aria-label="Ask about my voice" />
        <button id="btn-ask-coach" type="button" class="btn">Send</button>
      </div>
    </section>
  `;

  document.getElementById("btn-show-json")?.addEventListener("click", () => {
    document.getElementById("coach-json-box")?.classList.toggle("hidden");
  });

  const runCoach = async (q?: string) => {
    if (q) coachChatHistory.push({ role: "user", text: q });
    const { response, source } = await requestCoachAdvice(buildCoachPayload(history, q));
    coachChatHistory.push({ role: "coach", res: response, source });
    await renderCoachPage(root);
  };

  document.getElementById("btn-get-coach")?.addEventListener("click", () => void runCoach());
  document.getElementById("btn-ask-coach")?.addEventListener("click", () => {
    const q = (document.getElementById("coach-question") as HTMLInputElement).value.trim();
    if (q) void runCoach(q);
  });
}

function renderSettingsPage(root: HTMLElement): void {
  root.innerHTML = `
    <section class="card" style="max-width:560px;">
      <h2>Settings</h2>
      <div style="display:grid; gap:0.85rem; margin-top:0.75rem;">
        <label>Coach Language
          <select id="set-lang" style="width:100%; padding:0.55rem; margin-top:0.25rem; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text);">
            <option value="en" ${settings.language === "en" ? "selected" : ""}>English</option>
            <option value="kn" ${settings.language === "kn" ? "selected" : ""}>Kannada</option>
            <option value="hi" ${settings.language === "hi" ? "selected" : ""}>Hindi</option>
          </select>
        </label>
        <label>Daily Limit Metric
          <select id="set-metric" style="width:100%; padding:0.55rem; margin-top:0.25rem; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text);">
            <option value="dtSec" ${settings.limitMetric === "dtSec" ? "selected" : ""}>Time Dose Dt (seconds)</option>
            <option value="dcCycles" ${settings.limitMetric === "dcCycles" ? "selected" : ""}>Cycle Dose Dc (cycles)</option>
          </select>
        </label>
        <label>Daily Limit Value (default 3600s is an example, not clinically validated)
          <input id="set-limit" type="number" value="${settings.limitValue}" style="width:100%; padding:0.55rem; margin-top:0.25rem; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text);" />
        </label>
        <label>Continuous Voicing Rest Reminder (seconds)
          <input id="set-rest" type="number" value="${settings.restReminderSec}" style="width:100%; padding:0.55rem; margin-top:0.25rem; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text);" />
        </label>
        <label>Minimum Voiced Duration (frames, 10 ms/frame)
          <input id="set-mindur" type="number" min="1" max="20" value="${settings.minDurationFrames}" style="width:100%; padding:0.55rem; margin-top:0.25rem; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text);" />
        </label>
        <label style="display:flex; gap:0.5rem; align-items:center;">
          <input id="set-nearfield" type="checkbox" ${settings.nearFieldGatingEnabled ? "checked" : ""} ${
    settings.calibratedMinDb === null ? "disabled" : ""
  } />
          <span>Near-field gating (heuristic): reduces counting of distant voices; not speaker verification.${
            settings.calibratedMinDb !== null
              ? ` (Calibrated range: ${settings.calibratedMinDb.toFixed(1)} to ${settings.calibratedMaxDb?.toFixed(1)} dBFS)`
              : " (Calibrate 10s speaking level in 3-Step Setup first)"
          }</span>
        </label>
        ${
          classifier.getState() === "loaded"
            ? `<label style="display:flex; gap:0.5rem; align-items:center;">
                <input id="set-ml" type="checkbox" ${settings.mlClassifierEnabled ? "checked" : ""} />
                Enable On-Device Sound-Event Classifier
              </label>`
            : ""
        }
        <label style="display:flex; gap:0.5rem; align-items:center;">
          <input id="set-ai" type="checkbox" ${settings.aiCoachEnabled ? "checked" : ""} />
          Enable AI Voice Coach (off by default)
        </label>
        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
          <button id="btn-save-settings" type="button" class="btn">Save Settings</button>
          <button id="btn-wipe-settings" type="button" class="btn btn-danger">Delete All Local Data</button>
        </div>
      </div>
    </section>
  `;

  document.getElementById("btn-save-settings")?.addEventListener("click", async () => {
    settings.language = (document.getElementById("set-lang") as HTMLSelectElement).value as CoachLanguage;
    settings.limitMetric = (document.getElementById("set-metric") as HTMLSelectElement).value as "dtSec" | "dcCycles";
    settings.limitValue = Number((document.getElementById("set-limit") as HTMLInputElement).value);
    settings.restReminderSec = Number((document.getElementById("set-rest") as HTMLInputElement).value);
    settings.minDurationFrames = Number((document.getElementById("set-mindur") as HTMLInputElement).value);
    settings.nearFieldGatingEnabled = (document.getElementById("set-nearfield") as HTMLInputElement)?.checked ?? false;
    const mlInput = document.getElementById("set-ml") as HTMLInputElement | null;
    if (mlInput) {
      settings.mlClassifierEnabled = mlInput.checked;
      classifier.setEnabled(settings.mlClassifierEnabled);
    }
    settings.aiCoachEnabled = (document.getElementById("set-ai") as HTMLInputElement).checked;
    processor = buildProcessor();
    await saveSettings(settings);
    showToast("Settings saved locally.");
  });

  document.getElementById("btn-wipe-settings")?.addEventListener("click", async () => {
    await deleteAllLocalData();
    settings = { ...DEFAULT_SETTINGS };
    showToast("All local data erased.");
    renderSettingsPage(root);
  });
}

function openOnboardingModal(step: 1 | 2 | 3): void {
  const obRoot = document.getElementById("onboarding-root");
  if (!obRoot) return;
  let checkStream: MediaStream | null = null;

  const close = () => {
    checkStream?.getTracks().forEach((t) => t.stop());
    obRoot.innerHTML = "";
  };

  if (step === 1) {
    obRoot.innerHTML = `
      <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Onboarding step 1">
        <div class="modal-card">
          <span class="badge">Step 1 of 3 · Welcome</span>
          <h3 style="margin-top:0.6rem;">Welcome to VocalDose</h3>
          <p>Track your daily speaking time (Dt) and cycle load (Dc) privately in your browser. Raw audio never leaves your device.</p>
          <div style="display:flex; justify-content:flex-end; gap:0.5rem;">
            <button id="ob-close" class="btn btn-secondary">Close</button>
            <button id="ob-next" class="btn">Next: Mic Check</button>
          </div>
        </div>
      </div>`;
    document.getElementById("ob-close")?.addEventListener("click", close);
    document.getElementById("ob-next")?.addEventListener("click", () => openOnboardingModal(2));
  } else if (step === 2) {
    obRoot.innerHTML = `
      <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Onboarding step 2">
        <div class="modal-card">
          <span class="badge">Step 2 of 3 · Mic Check &amp; 10s Calibration</span>
          <h3 style="margin-top:0.6rem;">Speak Normally for 10 Seconds</h3>
          <p style="font-size:0.88rem; color:var(--muted);">Stores only your numeric level range (never audio) for the optional near-field gating heuristic: reduces counting of distant voices; not speaker verification.</p>
          <div class="level-meter-track" style="margin:0.75rem 0;"><div id="ob-lvl-bar" class="level-meter-fill"></div></div>
          <div id="ob-lvl-txt" style="font-size:0.85rem; color:var(--muted); margin-bottom:0.75rem;">${
            settings.calibratedMinDb !== null
              ? `Saved range: ${settings.calibratedMinDb.toFixed(1)} to ${settings.calibratedMaxDb?.toFixed(1)} dBFS`
              : "Ready to calibrate"
          }</div>
          <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap;">
            <button id="ob-test-mic" class="btn btn-secondary">Record 10s Level</button>
            <div style="display:flex; gap:0.5rem;">
              <button id="ob-close" class="btn btn-secondary">Close</button>
              <button id="ob-next" class="btn">Next: Set Limit</button>
            </div>
          </div>
        </div>
      </div>`;
    document.getElementById("ob-close")?.addEventListener("click", close);
    document.getElementById("ob-next")?.addEventListener("click", () => {
      close();
      openOnboardingModal(3);
    });
    document.getElementById("ob-test-mic")?.addEventListener("click", async () => {
      try {
        checkStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
        const ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(checkStream);
        const analyser = ctx.createAnalyser();
        src.connect(analyser);
        const buf = new Float32Array(400);
        const samplesDb: number[] = [];
        const startMs = Date.now();

        const tick = async () => {
          if (!checkStream) return;
          const elapsed = (Date.now() - startMs) / 1000;
          analyser.getFloatTimeDomainData(buf);
          const db = frameEnergyDbfs(buf);
          if (db > -55) samplesDb.push(db);
          const bar = document.getElementById("ob-lvl-bar");
          const txt = document.getElementById("ob-lvl-txt");
          if (bar) bar.style.width = `${Math.max(0, Math.min(100, ((db + 70) / 70) * 100)).toFixed(0)}%`;
          if (txt) txt.textContent = `Calibrating (${Math.min(10, elapsed).toFixed(0)}/10s): ${db.toFixed(1)} dBFS`;

          if (elapsed >= 10) {
            checkStream.getTracks().forEach((t) => t.stop());
            checkStream = null;
            void ctx.close();
            if (samplesDb.length > 0) {
              samplesDb.sort((a, b) => a - b);
              settings.calibratedMinDb = Number(samplesDb[Math.floor(samplesDb.length * 0.1)].toFixed(1));
              settings.calibratedMedianDb = Number(samplesDb[Math.floor(samplesDb.length * 0.5)].toFixed(1));
              settings.calibratedMaxDb = Number(samplesDb[Math.floor(samplesDb.length * 0.9)].toFixed(1));
              processor = buildProcessor();
              await saveSettings(settings);
              if (txt) {
                txt.textContent = `Saved level range: ${settings.calibratedMinDb} to ${settings.calibratedMaxDb} dBFS (no audio stored).`;
              }
            }
            return;
          }
          requestAnimationFrame(() => void tick());
        };
        void tick();
      } catch {
        const txt = document.getElementById("ob-lvl-txt");
        if (txt) txt.textContent = "Mic unavailable — you can still use Demo Mode or File Mode.";
      }
    });
  } else {
    obRoot.innerHTML = `
      <div class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Onboarding step 3">
        <div class="modal-card">
          <span class="badge">Step 3 of 3 · Personal Limit</span>
          <h3 style="margin-top:0.6rem;">Set Your Daily Limit</h3>
          <p style="font-size:0.88rem; color:var(--muted);">Default (3600 s = 60 min) is an example, not clinically validated.</p>
          <input id="ob-limit-input" type="number" value="${settings.limitValue}" style="width:100%; padding:0.6rem; margin-bottom:1rem; border-radius:8px; border:1px solid var(--border);" />
          <div style="display:flex; justify-content:flex-end; gap:0.5rem;">
            <button id="ob-close" class="btn btn-secondary">Cancel</button>
            <button id="ob-finish" class="btn">Finish</button>
          </div>
        </div>
      </div>`;
    document.getElementById("ob-close")?.addEventListener("click", close);
    document.getElementById("ob-finish")?.addEventListener("click", async () => {
      settings.limitValue = Number((document.getElementById("ob-limit-input") as HTMLInputElement).value) || 3600;
      await saveSettings(settings);
      close();
      showToast("Onboarding complete!");
      if (currentPage === "monitor") await renderMonitorPage(document.getElementById("page-root")!);
    });
  }
}

async function bootstrap(): Promise<void> {
  applyTheme();
  settings = await loadSettings();
  processor = buildProcessor();
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
  renderShell();
  await renderPage();
}

void bootstrap();
