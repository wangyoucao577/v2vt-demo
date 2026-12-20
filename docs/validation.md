# Validation

## Offline checks

Use the commands in the README. Unit cases cover capture evidence, paired revisions, duplicate and late messages, storage protection, test limits, identity checks and JWT validation. Local Worker integration tests use disposable signing inputs and a simulated adapter. Chrome UI checks use synthetic input and isolated response fixtures to verify language preferences, hidden captions, reading controls, persistence, refresh takeover, deletion and errors. These checks do not prove a live service works.

## Live checks

Run separately from CI with explicit test authorization. Verify the supervisor can stop the exact task, monitor all active runs and identify leftovers before sending audio. Use unique run IDs, attribute retries separately, split elapsed time at Beijing midnight and alert before crossing 180 daily minutes. Do not automatically stop ordinary personal use at the test limit.

The default automated ceiling is 10 minutes per agent. Reserve the 11-minute ceiling for a complete ten-minute English input and the 61-minute ceiling for a single uninterrupted 60-minute input. Select the matching supervisor and runner scenario only for those tests. Stop early enough for cleanup. Unconfirmed tasks block further paid tests until reconciled.

For a candidate release, measure speech end to visible final translation using an aligned input timeline and browser rendering evidence. Preserve missing and ambiguous rows. Compute nearest-rank P95 over the expected samples and verify final pairing, order, persistence and terminal state separately. Report sample size, clock error, SDK timings, first captions, memory baseline, peak, final memory and process scope. A short run or synthetic capture cannot certify a full-hour session or a physical microphone.

Test a live connection interruption and independent device loss, exercise two tabs and crash one renderer, and verify one task's control cannot affect the other. Check real-device capture and mobile foreground, lock and recovery behavior independently. Automatic source language only requires a verified start using the actual mode.

### Reproducible measurements

Live checks require an explicitly configured private server and an independent supervisor. Never use production credentials in a pull request. Give each concurrently running supervisor its own state directory and port, and sum all journals when reporting usage.

- `tests/endurance.mjs` accepts the loopback port, private state directory, audio file stem and private report path. It expects a WAV and a JSON file with its SHA-256 digest, leading silence in seconds, total speech-window seconds, repeat count, and one 600-second reference window. Each timeline entry has text in `words` and the VAD-adjusted `startMs` and `endMs` relative to that window. The reference `envelope` contains one RMS level per 10 ms of 16-bit audio.
- `tools/analyze-speech.py` takes the report and reference JSON as arguments. It uses NumPy to match input energy to the reference, links neighboring transcript fragments by text overlap and emits aggregate results and per-utterance timing. Review missing, ambiguous or reversed assignments before claiming a latency result. Sampled visible frames include screenshot and polling overhead.
- `tests/signal-loss.mjs` needs a test WAV with at least 30 seconds of silence after startup followed by continuous speech. It pauses delivery of real signaling frames and detaches the test peer's audio sender in separate windows. No system network settings are changed.
- `tests/resilience.mjs` compares two tabs using two different fixtures. With `TINGYI_HANDOFF=yes` it reloads and stops the first tab, verifies continuity in the second and compares saved text with the two reference transcripts. Without that option it exercises renderer crash cleanup.

These runners require explicit `TINGYI_REAL_TEST=yes` in a private, non-CI environment. Their outputs are test evidence, not source files.

## Release safeguards

On an isolated test PR intentionally fail a check and confirm the protected revision and production deployment remain unchanged. Repeat with a passing revision and inspect anonymous denial on every entry, authorized static loading, service identity isolation, rollback and older-page compatibility. Never run live translation in a general-purpose build or release job. Keep all real diagnostics, task metadata, test audio and reports outside the repository.
