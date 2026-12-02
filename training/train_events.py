"""Train a compact log-mel CNN sound-event classifier on ESC-50 (fold-based split).

Classes: speech, cough, throat-clear, laughter, clapping, other.
Exports a TensorFlow.js model to ../public/models/sound_event/ and saves
real held-out fold metrics to training/metrics.json.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import librosa
import numpy as np
import pandas as pd
import tensorflow as tf
from sklearn.metrics import classification_report, confusion_matrix

EVENT_CLASSES = ["speech", "cough", "throat-clear", "laughter", "clapping", "other"]
ESC50_MAP = {
    "coughing": "cough",
    "clapping": "clapping",
    "laughing": "laughter",
    # ESC-50 non-target classes map to "other"
}


def extract_logmel_windows(wav_path: Path, sr: int = 16000, window_frames: int = 48, n_mels: int = 40) -> list[np.ndarray]:
    y, _ = librosa.load(str(wav_path), sr=sr, mono=True)
    mel = librosa.feature.melspectrogram(y=y, sr=sr, n_fft=512, hop_length=160, win_length=400, n_mels=n_mels)
    log_mel = np.log(mel + 1e-6).T  # (T, n_mels)
    windows = []
    for start in range(0, max(1, len(log_mel) - window_frames + 1), window_frames // 2):
        w = log_mel[start : start + window_frames]
        if w.shape[0] < window_frames:
            w = np.pad(w, ((0, window_frames - w.shape[0]), (0, 0)))
        windows.append(w[..., np.newaxis].astype(np.float32))
    return windows


def build_cnn(input_shape: tuple[int, int, int], num_classes: int) -> tf.keras.Model:
    model = tf.keras.Sequential([
        tf.keras.layers.Input(shape=input_shape),
        tf.keras.layers.Conv2D(16, (3, 3), activation="relu", padding="same"),
        tf.keras.layers.MaxPool2D((2, 2)),
        tf.keras.layers.Conv2D(32, (3, 3), activation="relu", padding="same"),
        tf.keras.layers.GlobalAveragePooling2D(),
        tf.keras.layers.Dense(32, activation="relu"),
        tf.keras.layers.Dropout(0.3),
        tf.keras.layers.Dense(num_classes, activation="softmax"),
    ])
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--esc50-dir", type=Path, required=True, help="Path to ESC-50 root (containing meta/esc50.csv and audio/)")
    parser.add_argument("--test-fold", type=int, default=5, help="Held-out ESC-50 fold (1-5)")
    parser.add_argument("--epochs", type=int, default=15)
    parser.add_argument("--out-model-dir", type=Path, default=Path("../public/models/sound_event"))
    parser.add_argument("--out-metrics", type=Path, default=Path("metrics.json"))
    args = parser.parse_args()

    meta = pd.read_csv(args.esc50_dir / "meta" / "esc50.csv")
    audio_dir = args.esc50_dir / "audio"

    X_train, y_train, X_test, y_test = [], [], [], []
    for _, row in meta.iterrows():
        cls_name = ESC50_MAP.get(str(row["category"]), "other")
        label = EVENT_CLASSES.index(cls_name)
        wav_path = audio_dir / str(row["filename"])
        if not wav_path.exists():
            continue
        wins = extract_logmel_windows(wav_path)
        if int(row["fold"]) == args.test_fold:
            X_test.extend(wins)
            y_test.extend([label] * len(wins))
        else:
            X_train.extend(wins)
            y_train.extend([label] * len(wins))

    X_tr = np.array(X_train)
    y_tr = np.array(y_train)
    X_te = np.array(X_test)
    y_te = np.array(y_test)

    model = build_cnn(X_tr.shape[1:], len(EVENT_CLASSES))
    model.fit(X_tr, y_tr, epochs=args.epochs, batch_size=32, validation_split=0.1, verbose=2)

    preds = np.argmax(model.predict(X_te), axis=1)
    report = classification_report(y_te, preds, target_names=EVENT_CLASSES, output_dict=True, zero_division=0)
    cm = confusion_matrix(y_te, preds).tolist()

    args.out_metrics.parent.mkdir(parents=True, exist_ok=True)
    with open(args.out_metrics, "w", encoding="utf-8") as f:
        json.dump(
            {
                "dataset": "ESC-50",
                "test_fold": args.test_fold,
                "classification_report": report,
                "confusion_matrix": cm,
            },
            f,
            indent=2,
        )

    import tensorflowjs as tfjs
    args.out_model_dir.mkdir(parents=True, exist_ok=True)
    tfjs.converters.save_keras_model(model, str(args.out_model_dir))
    print(f"Saved TF.js model to {args.out_model_dir} and metrics to {args.out_metrics}")


if __name__ == "__main__":
    main()
