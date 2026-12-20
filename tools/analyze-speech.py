"""Analyze a private endurance result using a timed, RMS-labelled speech reference.

Only numeric timing and coverage data are written. Requires Python 3.10+ and NumPy.
"""
import csv
import json
import math
import sys
from pathlib import Path

import numpy as np


def percentile(numbers, fraction):
    if not numbers:
        return None
    return sorted(numbers)[math.ceil(fraction * len(numbers)) - 1]


def summary(delays):
    # Do not drop missing utterances from the distribution.
    ranked = [value if value is not None else math.inf for value in delays]
    return {
        "n": len(delays),
        "missing": delays.count(None),
        **{
            f"p{q}_ms": value if value is None or math.isfinite(value) else "missing"
            for q in (50, 95)
            for value in [percentile(ranked, q / 100)]
        },
    }


def correlate(energy, reference, start, at):
    # Match the local energy contour, not the arrival of an ASR message.
    # Each analysis frame is 10 ms. The original PCM never leaves the test fixture.
    center = round(at / 10)
    left = min(450, center)
    right = min(450, len(reference) - center)
    expected = reference[center - left : center + right]
    expected = expected - expected.mean()
    guess = np.searchsorted(energy[:, 0], start + at)
    first = max(left, guess - 200)
    last = min(guess + 201, len(energy) - right + 1)
    if first >= last or not np.linalg.norm(expected):
        return None, 0
    sample = np.log1p(energy[first-left:last+right-1, 2])
    n = len(expected)
    words = np.correlate(sample, expected, mode="valid")
    sums = np.insert(np.cumsum(sample), 0, 0)
    squares = np.insert(np.cumsum(sample**2), 0, 0)
    variance = np.maximum(0, squares[n:]-squares[:-n]-(sums[n:]-sums[:-n])**2/n)
    similarity = words / (np.linalg.norm(expected) * np.sqrt(variance) + 1e-12)
    best = int(np.argmax(similarity))
    value = float(similarity[best])
    if value < .65:
        return None, round(value, 4)
    point = first + best
    # Robust estimate from surrounding delivery times, excluding scheduler spikes.
    rows = energy[max(0,point-6):point+5]
    time = np.median(rows[:,0] - (rows[:,1]-energy[point-1,1])/1000)
    return int(round(time)), round(value, 4)


def analyze(file, plan):
    data = json.loads(file.read_text())
    assert data["audio"] == plan["sha256"]
    assert data["duration"] == plan["seconds"]
    energy = np.array([v for line in Path(str(file)+".energy").read_text().splitlines()
                       for v in json.loads(line)])
    interval = np.median(np.diff(energy[:,1]))
    if abs(interval - 10000) > 100:
        raise ValueError("Unexpected audio frame period")
    reference = np.tile(np.log1p(plan["envelope"]), plan["repeats"])
    frames = {f["order"]: f["observed"] for f in data["frames"]}
    turns = data["saved"]
    source = plan["timeline"]
    count = len(source) * plan["repeats"]
    matched = [[] for _ in range(count)]
    unmatched = []
    assignments = []
    for row in turns:
        if not row["matches"] or not row["matches"][0]["hits"]:
            unmatched.append(row["i"])
            continue
        index = row["matches"][0]["i"]
        matched[index].append(row)
        assignments.append(index)
    outputs = []
    for i, chunk in enumerate(matched):
        clip = source[i % len(source)]
        at = clip["endMs"] + (i // len(source))*600000
        end, similarity = correlate(energy, reference, data["start"], at)
        usable = chunk and all(r["paired"] and r["display"] and not r["conflict"]
                                 and r["order"] in frames for r in chunk)
        seen = max(frames[r["order"]] for r in chunk) if usable else None
        received = max(r["translation"] for r in chunk) if usable else None
        original = max(r["original"] for r in chunk) if usable else None
        outputs.append({
            "index": i, "reference_end_ms": at, "confidence": similarity, "input_end_ms": end,
            "turns": len(chunk), "original_ms": original, "translation_ms": received,
            "visible_ms": seen, "delay_ms": seen-end if end and seen else None,
            "render_ms": seen-received if seen else None,
        })
    target = file.with_suffix(".timing.csv")
    with target.open("w",newline="") as out:
        writer = csv.DictWriter(out, fieldnames=outputs[0].keys())
        writer.writeheader()
        writer.writerows(outputs)
    delays = [r["delay_ms"] for r in outputs]
    first, last = summary(delays[:len(source)]), summary(delays[-len(source):])
    mem = data["memory"][1:]  # Exclude the pre-login sample
    stats = data["after"]["stats"]
    details = {
        "duration": data["duration"], "all": summary(delays), "first": first, "last": last,
        "unmatchedTurns": unmatched,
        "assignmentReversals": sum(a>b for a,b in zip(assignments,assignments[1:])),
        "pairCount": sum(r["paired"] for r in turns), "rowCount": len(turns),
        "visibleRows": sum(r["display"] for r in turns),
        "comparedAfterReload": data["same"], "uniqueRows": len(set(r["order"] for r in turns)),
        "frames": len(frames), "frameBeforeReceipt": sum(
            r["translation"] is not None and frames.get(r["order"],math.inf) < r["translation"] for r in turns),
        "firstLast": [outputs[0],outputs[-1]], "minConfidence": min(r["confidence"] for r in outputs),
        "negativeDelays": sum(v is not None and v<0 for v in delays),
        "alertSeconds": sum(bool(s.get("alert")) for s in data["samples"]),
        "memory": {"samples": len(mem), "start": mem[0]["rss"], "end": mem[-1]["rss"],
                   "peak":max(m["rss"] for m in mem),"growth":mem[-1]["rss"]-mem[0]["rss"],
                   "sameProcesses":all(sorted(m["pid"])==sorted(mem[0]["pid"]) for m in mem),
                   "heapStart":mem[0]["JSHeapUsedSize"],"heapEnd":mem[-1]["JSHeapUsedSize"],
                   "cpuSeconds":round(mem[-1]["cpu"]-mem[0]["cpu"],2)},
        "readyToVoiceMs":data["origin"]["onset"]-data["ready"]["time"],
        "bytesBeforeVoice":data["initial"]["stats"].get("bytes"),
        "errors":data["errors"], "stopped":data["proof"],"micOff":data["micOff"],
        "stats":{k:stats.get(k) for k in ("readyMs","original","translation","originalFinal","translationFinal",
                    "stopMs","duplicate","gaps","unsaved","reconnects","renewals","invalid","filtered","conflict")},
    }
    file.with_suffix(".summary.json").write_text(json.dumps(details,indent=2))
    print(json.dumps(details,ensure_ascii=False))


if __name__ == "__main__":
    report = Path(sys.argv[1]).resolve()
    if report.is_relative_to(Path.cwd()) or report.parent.stat().st_mode & 0o077:
        raise ValueError("Use a private directory outside the repository")
    analyze(report, json.loads(Path(sys.argv[2]).read_text()))
