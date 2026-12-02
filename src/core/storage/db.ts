import { jsPDF } from "jspdf";
import type { DailyNumericSummary } from "../baseline/baseline";
import type { CoachLanguage } from "../coach/schema";

const DB_NAME = "vocaldose_db";
const DB_VERSION = 1;
const STORE_DAILY = "daily_summaries";
const STORE_SETTINGS = "settings";

export interface UserSettings {
  language: CoachLanguage;
  limitMetric: "dtSec" | "dcCycles";
  limitValue: number; // e.g., 3600 s (60 min) as an unvalidated example
  restReminderSec: number; // continuous voicing alert threshold
  aiCoachEnabled: boolean;
  mlClassifierEnabled: boolean;
  nearFieldGatingEnabled: boolean;
  calibratedMinDb: number | null;
  calibratedMedianDb: number | null;
  calibratedMaxDb: number | null;
  zScoreThreshold: number;
  minDurationFrames: number;
}

export const DEFAULT_SETTINGS: UserSettings = {
  language: "en",
  limitMetric: "dtSec",
  limitValue: 3600, // 60 min — labelled "example, not clinically validated" in UI
  restReminderSec: 120,
  aiCoachEnabled: false, // OFF by default
  mlClassifierEnabled: false,
  nearFieldGatingEnabled: false,
  calibratedMinDb: null,
  calibratedMedianDb: null,
  calibratedMaxDb: null,
  zScoreThreshold: 2.0,
  minDurationFrames: 3,
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DAILY)) {
        db.createObjectStore(STORE_DAILY, { keyPath: "date" });
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveDailySummary(summary: DailyNumericSummary): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, "readwrite");
    tx.objectStore(STORE_DAILY).put(summary);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllDailySummaries(): Promise<DailyNumericSummary[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DAILY, "readonly");
    const req = tx.objectStore(STORE_DAILY).getAll();
    req.onsuccess = () => {
      const rows = (req.result as DailyNumericSummary[]) || [];
      rows.sort((a, b) => a.date.localeCompare(b.date));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveSettings(settings: UserSettings): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_SETTINGS, "readwrite");
    tx.objectStore(STORE_SETTINGS).put({ id: "user", ...settings });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadSettings(): Promise<UserSettings> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_SETTINGS, "readonly");
      const req = tx.objectStore(STORE_SETTINGS).get("user");
      req.onsuccess = () => {
        if (!req.result) resolve({ ...DEFAULT_SETTINGS });
        else resolve({ ...DEFAULT_SETTINGS, ...req.result });
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function deleteAllLocalData(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_DAILY, STORE_SETTINGS], "readwrite");
    tx.objectStore(STORE_DAILY).clear();
    tx.objectStore(STORE_SETTINGS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function exportSummariesCsv(rows: DailyNumericSummary[]): string {
  const header = [
    "date",
    "dtSec",
    "pvPct",
    "dcCycles",
    "meanF0Hz",
    "relativeLevelProxyMeanDb",
    "longestContinuousVoicingSec",
    "restGapsCount",
    "excludedEventsTotal",
    "fatigueRating",
  ].join(",");
  const lines = rows.map((r) =>
    [
      r.date,
      r.dtSec.toFixed(2),
      r.pvPct.toFixed(2),
      r.dcCycles.toFixed(1),
      r.meanF0Hz.toFixed(1),
      r.relativeLevelProxyMeanDb.toFixed(1),
      r.longestContinuousVoicingSec.toFixed(2),
      r.restGapsCount,
      r.excludedEventsTotal,
      r.fatigueRating ?? "",
    ].join(",")
  );
  return [header, ...lines].join("\n");
}

export function exportWeeklyPdfReport(rows: DailyNumericSummary[]): void {
  const doc = new jsPDF();
  doc.setFontSize(16);
  doc.text("VocalDose — Weekly Self-Monitoring Summary", 14, 18);
  doc.setFontSize(10);
  doc.text("Self-monitoring tool only. Not a medical device or diagnosis.", 14, 25);

  let y = 36;
  doc.setFontSize(9);
  doc.text("Date | Dt (min) | Pv (%) | Dc (cycles) | Mean F0 (Hz) | Fatigue (1-5)", 14, y);
  y += 6;

  for (const r of rows.slice(-7)) {
    const line = `${r.date} | ${(r.dtSec / 60).toFixed(1)} | ${r.pvPct.toFixed(1)} | ${r.dcCycles.toFixed(0)} | ${r.meanF0Hz.toFixed(0)} | ${r.fatigueRating ?? "-"}`;
    doc.text(line, 14, y);
    y += 6;
  }

  doc.save("vocaldose-weekly-report.pdf");
}
