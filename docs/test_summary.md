# Test Summary

## 1. Web App Unit Tests (`npm test` via Vitest)
- **Command:** `npm test`
- **Result:** `3` test files passed, `7` tests passed (`358 ms`).
  - `tests/dsp.test.ts` (3 tests, synthetic signals only): YIN $F_0$ accuracy, streaming `Dt`/`Pv`/`Dc` & min-duration filter rejection, and sound-event exclusion.
  - `tests/coach.test.ts` (3 tests, mocked Groq API): strict numeric payload validation, multilingual (`en`/`kn`/`hi`) deterministic fallback schema validation, and `/api/coach` retry/fallback behavior.
  - `tests/baseline.test.ts` (1 test): rolling EWMA/std, z-score anomaly flagging, and limit ETA projection.

## 2. Production Build (`npm run build`)
- **Command:** `tsc && vite build`
- **Result:** Passed (`0` TypeScript errors, `dist/` bundle generated).

## 3. JS-to-Python Reference Vector Verification
- **Command:** `npm run export-vectors` -> `pytest tests/ -v` (in `vocaldose-eval/`)
- **Result:** `7 passed in 0.43s`, including `tests/test_js_vectors.py::test_matches_js_test_vectors PASSED`.
