# Renders narration.json with Kokoro (ONNX, CPU) into <out>/<id>.wav (24 kHz) + durations.json
# Usage: python tts_kokoro.py <model_dir> <narration.json> <out_dir> [voice] [speed]
import json, sys, os
import soundfile as sf
import numpy as np
from kokoro_onnx import Kokoro

model_dir, narr, out = sys.argv[1], sys.argv[2], sys.argv[3]
voice = sys.argv[4] if len(sys.argv) > 4 else "am_michael"
speed = float(sys.argv[5]) if len(sys.argv) > 5 else 1.0
k = Kokoro(os.path.join(model_dir, "kokoro-v1.0.onnx"), os.path.join(model_dir, "voices-v1.0.bin"))
os.makedirs(out, exist_ok=True)
lines = json.load(open(narr, encoding="utf-8-sig"))
durs = {}
for ln in lines:
    samples, sr = k.create(ln["text"], voice=voice, speed=speed, lang="en-us")
    tail = np.zeros(int(sr * 0.25), dtype=samples.dtype)  # short breath after each line
    audio = np.concatenate([samples, tail])
    sf.write(os.path.join(out, f"{ln['id']}.wav"), audio, sr)
    durs[ln["id"]] = round(len(audio) / sr, 2)
    print(ln["id"], durs[ln["id"]], flush=True)
json.dump(durs, open(os.path.join(os.path.dirname(os.path.abspath(narr)), "durations.json"), "w"))
