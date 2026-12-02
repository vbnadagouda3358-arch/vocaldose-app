import { describe, expect, it, vi } from "vitest";
import { handleCoachRequest } from "../api/coach";
import {
  deterministicFallbackCoach,
  validateCoachPayload,
  validateCoachResponse,
  type CoachPayload,
} from "../src/core/coach/schema";

const validPayload: CoachPayload = {
  language: "en",
  dtSec: 600,
  pvPct: 25,
  dcCycles: 108000,
  f0Stats: { meanHz: 180, medianHz: 178, minHz: 110, maxHz: 260 },
  levelProxyStats: { meanDb: -24, maxDb: -12 },
  longestContinuousVoicingSec: 18,
  restGapsCount: 12,
  excludedEventsTotal: 3,
  userLimit: { metric: "dtSec", value: 3600 },
  history7d: [{ date: "2026-12-01", dtSec: 550, pvPct: 22, dcCycles: 99000 }],
};

describe("coach validation, fallback, and mocked Groq proxy", () => {
  it("rejects payloads with audio or unknown fields", () => {
    expect(validateCoachPayload(validPayload)).toBe(true);
    expect(validateCoachPayload({ ...validPayload, rawAudio: [0.1, 0.2] })).toBe(false);
    expect(validateCoachPayload({ ...validPayload, transcript: "hello" })).toBe(false);
  });

  it("validates structured coach response and multilingual fallback", () => {
    for (const lang of ["en", "kn", "hi"] as const) {
      const fb = deterministicFallbackCoach({ ...validPayload, language: lang });
      expect(validateCoachResponse(fb)).toBe(true);
    }
  });

  it("calls mocked Groq API and falls back cleanly on invalid JSON", async () => {
    process.env.GROQ_API_KEY = "test-key";
    const mockOkFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: "Dt is 10.0 min.",
                observations: ["Mean F0 is 180 Hz."],
                suggestions: ["Take a 2-minute rest break."],
                caution: "Not medical advice.",
              }),
            },
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const okRes = await handleCoachRequest(validPayload, "127.0.0.1", mockOkFetch);
    expect(okRes.status).toBe(200);
    expect(okRes.body.source).toBe("groq");

    const mockBadFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "not-json" } }] }),
    })) as unknown as typeof fetch;

    const fbRes = await handleCoachRequest(validPayload, "127.0.0.2", mockBadFetch);
    expect(fbRes.status).toBe(200);
    expect(fbRes.body.source).toBe("fallback");
    expect(validateCoachResponse(fbRes.body.response)).toBe(true);
  });
});
