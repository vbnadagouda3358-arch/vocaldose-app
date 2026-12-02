import {
  deterministicFallbackCoach,
  validateCoachPayload,
  validateCoachResponse,
  type CoachPayload,
  type CoachResponse,
} from "./schema";

export async function requestCoachAdvice(
  payload: CoachPayload,
  endpoint = "/api/coach",
  fetchFn: typeof fetch = fetch
): Promise<{ response: CoachResponse; source: "groq" | "fallback" }> {
  if (!validateCoachPayload(payload)) {
    throw new Error("Invalid coach payload: only validated numeric summaries are allowed.");
  }

  try {
    const res = await fetchFn(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { response: deterministicFallbackCoach(payload), source: "fallback" };
    }
    const data = (await res.json()) as { response?: unknown; source?: string };
    if (validateCoachResponse(data.response)) {
      return {
        response: data.response,
        source: data.source === "groq" ? "groq" : "fallback",
      };
    }
  } catch {
    // Network or offline fallback
  }

  return { response: deterministicFallbackCoach(payload), source: "fallback" };
}
