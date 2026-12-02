# Offline benchmark: search layer before and after

Simulated provider latency 120 ms per call. Same code paths as the server, no network. Model tokens and time to first token are not simulated; they are reported by the live evaluation.

| Scenario | Metric | Before (previous search layer) | After |
| --- | --- | --- | --- |
| S1 five independent lookups | wall time | 625 ms sequential / 122 ms unbounded | 254 ms (limit 4) |
| S1 five independent lookups | provider calls | 5 | 5 |
| S2 eight queries, three are rewordings | provider calls | 7 | 5 |
| S2 eight queries, three are rewordings | est. search cost | $0.056 | $0.040 |
| S3 same lookups again next turn, reworded | provider calls (turn 2) | 5 | 0 |
| S3 same lookups again next turn, reworded | turn 2 search time | 120 ms+ | 1 ms (5 cache hits) |
| S4 runaway: 20 distinct lookups | provider calls | 20 | 6 (budget 6) |
| S4 runaway: 20 distinct lookups | est. search cost | $0.160 | $0.048 |
| S5 pages that contain instructions | pages passing instructions to the model | 5 of 5 | 0 of 5 |
| S5 pages that contain instructions | facts kept | 5 of 5 | 5 of 5 |
