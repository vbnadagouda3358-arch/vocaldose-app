# VocalDose — Privacy-Preserving Browser Vocal Load Monitor

VocalDose is a browser-based, offline-capable PWA for teachers and voice professionals to monitor daily vocal load (`Dt`, `Pv`, `Dc`, and an uncalibrated relative level proxy) without raw audio ever leaving the device.

> **Disclaimer:** VocalDose is a self-monitoring wellness tool, **not a medical device**, and does **not** provide medical diagnoses.

## Quickstart

```bash
npm install
npm run dev
```

## Build & Test

```bash
npm test            # Vitest unit tests (synthetic signals + mocked Groq API)
npm run build       # TypeScript check + Vite production bundle (dist/)
npm run export-vectors  # Export JS test vectors for Python reference verification
```

## Optional: Train On-Device Sound-Event Classifier

```bash
cd training
pip install -r requirements.txt
python train_events.py --esc50-dir /path/to/esc50 --test-fold 5
```

This outputs `training/metrics.json` (real held-out fold metrics) and exports the TF.js model to `public/models/sound_event/`.

## Deployment (Vercel)

1. Push `vocaldose-app/` to GitHub or deploy via Vercel CLI (`vercel --prod`).
2. Set environment variables in Vercel Project Settings (never commit keys):
   - `GROQ_API_KEY`: your Groq API key
   - `GROQ_MODEL`: e.g. `openai/gpt-oss-120b` (current Groq production replacement for `llama-3.3-70b-versatile`)
3. Static frontend builds to `dist/`; `api/coach.ts` deploys automatically as `/api/coach`.

See `docs/` for architecture diagrams, privacy/threat model, design decisions, and test summary.
