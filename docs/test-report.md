# VocalDose Test & Verification Report

## 1. Automated Unit Tests (`npm test` via Vitest)
- **Command:** `npm test`
- **Result:** **3 test files passed, 9 tests passed, 0 failed** (`422 ms`).
  - `tests/dsp.test.ts` (`5/5` passed, synthetic signals only):
    - YIN $F_0$ accuracy on synthetic harmonic frames (`110`, `185`, `290` Hz)
    - Streaming `Dt`, `Pv`, `Dc` accumulation and `< 3`-frame burst rejection
    - Non-speech event exclusion
    - Near-field gating heuristic ablation (`nearFieldGatingEnabled` on vs. off)
    - `SoundEventClassifier.getState()` defaults to `"not-installed"` honestly
  - `tests/coach.test.ts` (`3/3` passed, mocked Groq API):
    - Rejects audio/transcript/unknown fields in payload
    - Validates multilingual (`en`, `kn`, `hi`) fallback schema
    - Verifies `/api/coach` mocked Groq response + invalid-JSON fallback
  - `tests/baseline.test.ts` (`1/1` passed):
    - Rolling EWMA/std, z-score anomaly flagging, and limit ETA projection

## 2. Production Build (`npm run build`)
- **Command:** `tsc && vite build`
- **Result:** Passed (`0` TypeScript errors, `1,508` modules transformed, `chart-*.js` lazy-loaded).

## 3. Responsive Layout & Overflow Check (`360 px` & `1280 px`)
- **Tool:** Headless Google Chrome (`1280×800` desktop & `360×780` mobile, light & dark themes, all 7 pages = `28` views).
- **Result:** `Overflow issues: NONE` (`document.documentElement.scrollWidth <= window.innerWidth` on all 28 views).
- **Screenshots:** Saved to `docs/screenshots/`.
