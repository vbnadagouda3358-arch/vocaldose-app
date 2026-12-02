export type CoachLanguage = "en" | "kn" | "hi";

export interface CoachPayload {
  language: CoachLanguage;
  dtSec: number;
  pvPct: number;
  dcCycles: number;
  f0Stats: {
    meanHz: number;
    medianHz: number;
    minHz: number;
    maxHz: number;
  };
  levelProxyStats: {
    meanDb: number;
    maxDb: number;
  };
  longestContinuousVoicingSec: number;
  restGapsCount: number;
  excludedEventsTotal: number;
  userLimit: {
    metric: "dtSec" | "dcCycles";
    value: number;
  };
  history7d: Array<{
    date: string;
    dtSec: number;
    pvPct: number;
    dcCycles: number;
  }>;
  question?: string;
}

export interface CoachResponse {
  summary: string;
  observations: string[];
  suggestions: string[];
  caution: string;
}

const ALLOWED_PAYLOAD_KEYS = new Set([
  "language",
  "dtSec",
  "pvPct",
  "dcCycles",
  "f0Stats",
  "levelProxyStats",
  "longestContinuousVoicingSec",
  "restGapsCount",
  "excludedEventsTotal",
  "userLimit",
  "history7d",
  "question",
]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function validateCoachPayload(raw: unknown): raw is CoachPayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(k)) return false;
  }
  if (obj.language !== "en" && obj.language !== "kn" && obj.language !== "hi") return false;
  if (
    !isFiniteNum(obj.dtSec) ||
    !isFiniteNum(obj.pvPct) ||
    !isFiniteNum(obj.dcCycles) ||
    !isFiniteNum(obj.longestContinuousVoicingSec) ||
    !isFiniteNum(obj.restGapsCount) ||
    !isFiniteNum(obj.excludedEventsTotal)
  ) {
    return false;
  }
  const f0 = obj.f0Stats as Record<string, unknown> | undefined;
  if (!f0 || !isFiniteNum(f0.meanHz) || !isFiniteNum(f0.medianHz) || !isFiniteNum(f0.minHz) || !isFiniteNum(f0.maxHz)) {
    return false;
  }
  const lvl = obj.levelProxyStats as Record<string, unknown> | undefined;
  if (!lvl || !isFiniteNum(lvl.meanDb) || !isFiniteNum(lvl.maxDb)) {
    return false;
  }
  const lim = obj.userLimit as Record<string, unknown> | undefined;
  if (!lim || (lim.metric !== "dtSec" && lim.metric !== "dcCycles") || !isFiniteNum(lim.value)) {
    return false;
  }
  if (!Array.isArray(obj.history7d) || obj.history7d.length > 7) return false;
  for (const day of obj.history7d) {
    if (!day || typeof day !== "object") return false;
    const d = day as Record<string, unknown>;
    if (
      typeof d.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(d.date) ||
      !isFiniteNum(d.dtSec) ||
      !isFiniteNum(d.pvPct) ||
      !isFiniteNum(d.dcCycles)
    ) {
      return false;
    }
  }
  if (obj.question !== undefined) {
    if (typeof obj.question !== "string" || obj.question.length > 300) return false;
  }
  return true;
}

export function validateCoachResponse(raw: unknown): raw is CoachResponse {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.summary !== "string" || obj.summary.trim().length === 0) return false;
  if (!Array.isArray(obj.observations) || obj.observations.some((x) => typeof x !== "string")) return false;
  if (!Array.isArray(obj.suggestions) || obj.suggestions.some((x) => typeof x !== "string")) return false;
  if (typeof obj.caution !== "string" || obj.caution.trim().length === 0) return false;
  return true;
}

export function deterministicFallbackCoach(payload: CoachPayload): CoachResponse {
  const dtMin = (payload.dtSec / 60).toFixed(1);
  const pv = payload.pvPct.toFixed(1);
  const dcK = (payload.dcCycles / 1000).toFixed(1);
  const limitVal =
    payload.userLimit.metric === "dtSec"
      ? `${(payload.userLimit.value / 60).toFixed(1)} min`
      : `${(payload.userLimit.value / 1000).toFixed(1)}k cycles`;
  const currentVal = payload.userLimit.metric === "dtSec" ? payload.dtSec : payload.dcCycles;
  const pctLimit = payload.userLimit.value > 0 ? ((100 * currentVal) / payload.userLimit.value).toFixed(0) : "0";

  if (payload.language === "hi") {
    return {
      summary: `आज का आपका वॉइस टाइम डोज़ ${dtMin} मिनट (Pv: ${pv}%, Dc: ${dcK}k साइकिल) है, जो आपकी निर्धारित सीमा (${limitVal}) का ${pctLimit}% है।`,
      observations: [
        `लगातार बोलने की अधिकतम अवधि ${payload.longestContinuousVoicingSec.toFixed(1)} सेकंड रही और ${payload.restGapsCount} विराम अंतराल दर्ज हुए।`,
        `औसत F0 ${payload.f0Stats.meanHz.toFixed(0)} Hz और ${payload.excludedEventsTotal} गैर-भाषण ध्वनियाँ (जैसे खांसी/ताली) अलग की गईं।`,
      ],
      suggestions: [
        "हर 20–30 मिनट बोलने के बाद 2–3 मिनट का मौन विश्राम लें और पानी पिएं।",
        "गले पर ज़ोर कम करने के लिए शांत वातावरण में धीमी और संतुलित गति से बोलें।",
      ],
      caution: "यह AI-आधारित या नियम-आधारित सामान्य सुझाव है, चिकित्सा सलाह नहीं। लगातार आवाज़ बैठने या दर्द होने पर ENT डॉक्टर या स्पीच-लैंग्वेज पैथोलॉजिस्ट से मिलें।",
    };
  }

  if (payload.language === "kn") {
    return {
      summary: `ಇಂದಿನ ನಿಮ್ಮ ಧ್ವನಿ ಸಮಯ (Dt) ${dtMin} ನಿಮಿಷಗಳು (Pv: ${pv}%, Dc: ${dcK}k ಚಕ್ರಗಳು), ಇದು ನಿಮ್ಮ ದೈನಂದಿನ ಮಿತಿಯ (${limitVal}) ${pctLimit}% ಆಗಿದೆ.`,
      observations: [
        `ನಿರಂತರವಾಗಿ ಮಾತನಾಡಿದ ಗರಿಷ್ಠ ಅವಧಿ ${payload.longestContinuousVoicingSec.toFixed(1)} ಸೆಕೆಂಡುಗಳು ಮತ್ತು ${payload.restGapsCount} ವಿಶ್ರಾಂತಿ ಅಂತರಗಳು ದಾಖಲಾಗಿವೆ.`,
        `ಸರಾಸರಿ F0 ${payload.f0Stats.meanHz.toFixed(0)} Hz ಹಾಗೂ ${payload.excludedEventsTotal} ಭಾಷಣೇತರ ಶಬ್ದಗಳನ್ನು ಹೊರಗಿಡಲಾಗಿದೆ.`,
      ],
      suggestions: [
        "ಪ್ರತಿ 20–30 ನಿಮಿಷಗಳ ಮಾತಿನ ನಂತರ 2–3 ನಿಮಿಷಗಳ ಧ್ವನಿ ವಿಶ್ರಾಂತಿ ತೆಗೆದುಕೊಳ್ಳಿ ಮತ್ತು ಸಾಕಷ್ಟು ನೀರು ಕುಡಿಯಿರಿ.",
        "ಗಂಟಲಿನ ಒತ್ತಡ ಕಡಿಮೆ ಮಾಡಲು ನಿಧಾನವಾಗಿ ಮತ್ತು ಸಮತೋಲಿತ ಸ್ವರದಲ್ಲಿ ಮಾತನಾಡಿ.",
      ],
      caution: "ಇದು ವೈದ್ಯಕೀಯ ಸಲಹೆಯಲ್ಲ. ನಿರಂತರ ಧ್ವನಿ ಗೊರಗೊರ ಅಥವಾ ನೋವು ಇದ್ದರೆ ENT ತಜ್ಞರು ಅಥವಾ ಸ್ಪೀಚ್-ಲ್ಯಾಂಗ್ವೇಜ್ ಪ್ಯಾಥಾಲಜಿಸ್ಟ್ ಅವರನ್ನು ಸಂಪರ್ಕಿಸಿ.",
    };
  }

  return {
    summary: `Today's recorded time dose is ${dtMin} min (Pv: ${pv}%, Dc: ${dcK}k cycles), which is ${pctLimit}% of your personal limit (${limitVal}).`,
    observations: [
      `Longest continuous voicing bout: ${payload.longestContinuousVoicingSec.toFixed(1)} s with ${payload.restGapsCount} rest gaps (>=0.5 s).`,
      `Mean F0: ${payload.f0Stats.meanHz.toFixed(0)} Hz; ${payload.excludedEventsTotal} non-speech events were excluded from dose accumulation.`,
    ],
    suggestions: [
      "Schedule short 2–3 minute vocal rest breaks between speaking blocks and stay hydrated.",
      "Use balanced pacing and avoid pushing volume in noisy rooms.",
    ],
    caution:
      "Self-monitoring wellness guidance only, not medical advice. If you experience persistent hoarseness or throat pain, consult an ENT specialist or speech-language pathologist.",
  };
}
