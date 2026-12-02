# Privacy & Threat Model

1. **Zero Audio Egress**: `getUserMedia` feeds an `AudioWorklet` in-browser; raw PCM frames are processed in memory and discarded immediately after computing frame F0, energy, and event class.
2. **Opt-In AI Coach**: Disabled by default (`aiCoachEnabled: false`). Requires explicit user consent and provides an "Inspect Exact JSON Payload" button before sending.
3. **Strict Schema Enforcement**: Both client (`src/core/coach/client.ts`) and server (`api/coach.ts`) validate payloads against `ALLOWED_PAYLOAD_KEYS`, rejecting any unknown fields, audio arrays, transcripts, or identifiers, and capping request size at 8 KB with per-IP rate limiting (10 req/min).
4. **API Key Isolation**: `GROQ_API_KEY` is read exclusively from server environment variables in `api/coach.ts` and is never exposed in the Vite client bundle.
5. **Local Erasure**: Users can wipe all IndexedDB summaries and settings at any time via **History -> Delete All Data**.
