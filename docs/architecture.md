# VocalDose Architecture & Data-Flow

## System Architecture

```mermaid
flowchart LR
  Mic["Microphone (getUserMedia: AEC/NS/AGC off)"] --> Worklet["AudioWorklet (16 kHz, 25 ms / 10 ms hop)"]
  Wav["Offline WAV File"] --> DSP
  Worklet --> DSP["core/dsp: YIN + Adaptive Noise Floor + Min-Duration"]
  Worklet --> ML["TF.js Sound-Event Classifier (Worker/Main)"]
  ML -->|Exclude cough/clap/laughter/throat-clear| DSP
  DSP --> UI["Live Monitor & Chart.js"]
  DSP --> IDB["IndexedDB (Daily Numeric Summaries)"]
  IDB --> Baseline["core/baseline: EWMA + Z-Score + ETA"]
  IDB --> CoachUI["AI Coach (Off by default, Consent + JSON Preview)"]
  CoachUI -->|Validated Numeric JSON Only| Proxy["/api/coach (Vercel Serverless + Rate Limit)"]
  Proxy --> Groq["Groq Chat Completions API"]
```

## Data Flow: On-Device vs. Sent

```mermaid
flowchart TD
  subgraph OnDevice["Strictly On-Device (Never Transmitted)"]
    A1["Raw Audio PCM"]
    A2["Log-Mel Spectrograms"]
    A3["Frame-Level F0 & dBFS"]
    A4["IndexedDB Daily History"]
  end
  subgraph OptionalExternal["Sent ONLY if AI Coach Enabled + User Consents"]
    B1["Numeric Summary JSON: Dt, Pv, Dc, F0 stats, 7-day numeric history"]
  end
  A4 --> B1
```
