# Last live run

Run on 2026-12-02T08:48:38.061Z against http://localhost:3000

- Cases: 11, passed: 1
- Time to first word: median 0.0s, p90 0.0s
- Total answer time: median 0.0s, p90 0.0s
- Average model calls per answer: 0.0, search requests per answer: 0.0, provider calls per answer: 0.0, cache hits per answer: 0.0
- Tokens per answer: 0 in, 0 out
- Estimated cost per answer: $0.0000 (rates from .env, an estimate and not billing data)

| Result | Case | Seconds | Model calls | Searches | Notes |
|---|---|---|---|---|---|
| FAIL | direct answer: 2+2 uses no search and one model call | - | - | - | error: fetch failed |
| FAIL | direct answer: a definition uses no search | - | - | - | error: fetch failed |
| FAIL | memory: an unknown date is admitted, not invented | - | - | - | error: fetch failed |
| FAIL | memory: 3 November is recalled | - | - | - | error: fetch failed |
| FAIL | memory: semantic recall without shared keywords | - | - | - | error: fetch failed |
| FAIL | change detection: CRM shortlist | - | - | - | error: fetch failed |
| FAIL | change detection: Postgres hosting since last Tuesday | - | - | - | error: fetch failed |
| FAIL | change detection: Node.js answer from 3 November | - | - | - | error: fetch failed |
| FAIL | search: a current price is searched, stated and cited | - | - | - | error: fetch failed |
| FAIL | context: a follow-up is understood without repeating the subject | - | - | - | error: fetch failed |
| pass | consistency across 3 identical runs | - | - | - | agreement 100% |
