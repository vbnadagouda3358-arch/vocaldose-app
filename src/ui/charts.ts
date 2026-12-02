import type { Chart as ChartType } from "chart.js";

let chartModulePromise: Promise<typeof import("chart.js")> | null = null;

async function getChartCtor() {
  if (!chartModulePromise) {
    chartModulePromise = import("chart.js").then((mod) => {
      mod.Chart.register(...mod.registerables);
      return mod;
    });
  }
  const mod = await chartModulePromise;
  return mod.Chart;
}

function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

export async function createBarHistogramChart(
  canvas: HTMLCanvasElement,
  labels: string[],
  data: number[],
  label: string,
  colorVar = "--brand"
): Promise<ChartType> {
  const Chart = await getChartCtor();
  const color = cssVar(colorVar, "#0d5c63");
  const muted = cssVar("--muted", "#4a6266");
  const border = cssVar("--border", "#d7e2e3");

  return new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label,
          data,
          backgroundColor: color,
          borderRadius: 6,
          borderSkipped: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: { mode: "index", intersect: false },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: muted, maxRotation: 0, autoSkip: true } },
        y: { grid: { color: border }, ticks: { color: muted }, beginAtZero: true },
      },
    },
  });
}

export async function createWeeklyHistoryChart(
  canvas: HTMLCanvasElement,
  labels: string[],
  dtMinutes: number[],
  baselineMinutes: number
): Promise<ChartType> {
  const Chart = await getChartCtor();
  const brand = cssVar("--brand", "#0d5c63");
  const accent = cssVar("--accent", "#e76f51");
  const muted = cssVar("--muted", "#4a6266");
  const border = cssVar("--border", "#d7e2e3");

  return new Chart(canvas, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Time Dose Dt (min)",
          data: dtMinutes,
          backgroundColor: brand,
          borderRadius: 8,
        },
        {
          type: "line",
          label: "Rolling Baseline (EWMA)",
          data: labels.map(() => Number(baselineMinutes.toFixed(1))),
          borderColor: accent,
          borderDash: [6, 4],
          pointRadius: 0,
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { grid: { display: false }, ticks: { color: muted } },
        y: { grid: { color: border }, ticks: { color: muted }, beginAtZero: true },
      },
    },
  });
}

export async function createFatigueScatterChart(
  canvas: HTMLCanvasElement,
  points: Array<{ x: number; y: number }>
): Promise<ChartType> {
  const Chart = await getChartCtor();
  const accent = cssVar("--accent", "#e76f51");
  const muted = cssVar("--muted", "#4a6266");
  const border = cssVar("--border", "#d7e2e3");

  return new Chart(canvas, {
    type: "scatter",
    data: {
      datasets: [
        {
          label: "Self-Reported Fatigue (1–5) vs Dt (min)",
          data: points,
          backgroundColor: accent,
          pointRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { title: { display: true, text: "Dt (min)", color: muted }, grid: { color: border }, ticks: { color: muted } },
        y: { min: 1, max: 5, title: { display: true, text: "Fatigue (1–5)", color: muted }, grid: { color: border }, ticks: { color: muted, stepSize: 1 } },
      },
    },
  });
}
