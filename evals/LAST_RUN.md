# Last live run

Run on 2026-12-02T09:11:42.132Z against http://localhost:3000

- Cases: 11, passed: 10
- Time to first word: median 4.6s, p90 10.7s
- Total answer time: median 4.7s, p90 11.1s
- Average model calls per answer: 1.9, search requests per answer: 1.5, provider calls per answer: 1.5, cache hits per answer: 0.1
- Tokens per answer: 10030 in, 424 out
- Estimated cost per answer: $0.0170 (rates from .env, an estimate and not billing data)

| Result | Case | Seconds | Model calls | Searches | Notes |
|---|---|---|---|---|---|
| pass | direct answer: 2+2 uses no search and one model call | 1.1 | 1 | 0 |  |
| pass | direct answer: a definition uses no search | 2.2 | 1 | 0 |  |
| pass | memory: an unknown date is admitted, not invented | 1.2 | 1 | 0 |  |
| pass | memory: 3 November is recalled | 1.4 | 1 | 0 |  |
| pass | memory: semantic recall without shared keywords | 6.2 | 2 | 3 |  |
| pass | change detection: CRM shortlist | 13.9 | 3 | 6 |  |
| pass | change detection: Postgres hosting since last Tuesday | 8.2 | 3 | 3 |  |
| pass | change detection: Node.js answer from 3 November | 11.1 | 3 | 2 |  |
| pass | search: a current price is searched, stated and cited | 4.7 | 2 | 1 |  |
| pass | context: a follow-up is understood without repeating the subject | 3.6 | 2 | 1 |  |
| FAIL | consistency across 3 identical runs | - | - | - | 1 run(s) gave no answer or no prices; agreement 29% |
