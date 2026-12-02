import {
  deterministicFallbackCoach,
  validateCoachPayload,
  validateCoachResponse,
  type CoachPayload,
  type CoachResponse,
} from "../src/core/coach/schema";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const MAX_BODY_BYTES = 8192;

// Simple in-memory per-IP sliding-window rate limiter (10 requests / minute)
const rateMap = new Map<string, number[]>();
const RATE_LIMIT = 10;
const WINDOW_MS = 60_000;

export function isRateLimited(ip: string, now = Date.now()): boolean {
  const hits = (rateMap.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    rateMap.set(ip, hits);
    return true;
  }
  hits.push(now);
  rateMap.set(ip, hits);
  return false;
}

function buildSystemPrompt(language: CoachPayload["language"]): string {
  const langName =
    language === "kn" ? "Kannada" : language === "hi" ? "Hindi" : "English";
  return [
    "You are a voice-wellness coach for teachers and voice professionals, NOT a doctor.",
    "NEVER diagnose medical conditions or name voice disorders.",
    "ONLY reference the exact numeric values supplied in the JSON payload; NEVER invent statistics, thresholds, or clinical claims.",
    "Give practical, non-clinical vocal hygiene advice (rest breaks, hydration, pacing, technique).",
    "Recommend consulting an ENT specialist or speech-language pathologist if the user reports persistent hoarseness or pain.",
    `Reply strictly in ${langName}.`,
    'Output valid JSON ONLY matching this exact schema: {"summary": string, "observations": string[], "suggestions": string[], "caution": string}.',
  ].join(" ");
}

async function callGroqOnce(
  payload: CoachPayload,
  apiKey: string,
  model: string,
  fetchFn: typeof fetch = fetch
): Promise<CoachResponse | null> {
  const res = await fetchFn(GROQ_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 500,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: buildSystemPrompt(payload.language) },
        { role: "user", content: JSON.stringify(payload) },
      ],
    }),
  });

  if (!res.ok) return null;
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) return null;

  try {
    const parsed = JSON.parse(content);
    return validateCoachResponse(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function handleCoachRequest(
  rawBody: unknown,
  ip = "unknown",
  fetchFn: typeof fetch = fetch
): Promise<{ status: number; body: { response?: CoachResponse; source?: string; error?: string } }> {
  if (isRateLimited(ip)) {
    return { status: 429, body: { error: "Rate limit exceeded. Try again in a minute." } };
  }

  const serialized = JSON.stringify(rawBody ?? {});
  if (Buffer.byteLength(serialized, "utf8") > MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Payload exceeds maximum allowed size." } };
  }

  if (!validateCoachPayload(rawBody)) {
    return {
      status: 400,
      body: { error: "Invalid payload: only validated numeric summaries are accepted." },
    };
  }

  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    return {
      status: 200,
      body: { response: deterministicFallbackCoach(rawBody), source: "fallback" },
    };
  }

  const model = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
  // Try Groq, retry once on invalid output, then fall back to deterministic coach
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const parsed = await callGroqOnce(rawBody, apiKey, model, fetchFn);
      if (parsed) {
        return { status: 200, body: { response: parsed, source: "groq" } };
      }
    } catch {
      // Retry once
    }
  }

  return {
    status: 200,
    body: { response: deterministicFallbackCoach(rawBody), source: "fallback" },
  };
}

// Vercel Node.js serverless handler
export default async function handler(req: any, res: any): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  const ip = String(req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || "unknown");
  const result = await handleCoachRequest(req.body, ip);
  res.status(result.status).json(result.body);
}
