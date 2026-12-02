# Design Decisions

1. **Streaming Noise-Floor Tracker vs. Whole-Recording Peak**: Real-time monitoring cannot peek into future frames. An asymmetric EMA noise-floor tracker adapts rapidly downward during pauses and slowly upward, avoiding contamination by speech bursts.
2. **Streaming Min-Duration Filter (Default 3 Frames / 30 ms)**: Rejects transient clicks and short non-speech impulses by buffering pending voiced frames until `minDurationFrames` is reached before committing to `Dt` and `Dc`.
3. **Uncalibrated Relative Level Proxy**: Browser microphones lack hardware SPL calibration. VocalDose explicitly labels level in dBFS as `"relative level proxy, uncalibrated"` and never computes distance dose in meters.
4. **Switchable ML Event Classifier**: Can be toggled ON/OFF in real time so the plain DSP gate can be compared against ML-assisted exclusion of cough, throat-clear, laughter, and clapping.
5. **Deterministic Coach Fallback**: If `GROQ_API_KEY` is unset, offline, or Groq returns invalid JSON after one retry, `deterministicFallbackCoach` generates schema-valid multilingual advice (`en`, `kn`, `hi`) strictly from the user's numeric summary.
