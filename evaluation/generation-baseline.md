
# Generation Evaluation — Initial Baseline

Date: 2026-11-29
Branch: feat/generation-evaluation
Base commit: 12aa5d9
Cases: 6
Retrieval: Top 3 Vectorize matches

## Automated Results

- Successful responses: 6/6
- Valid citation references: 4/4
- Complete required retrieved evidence: 3/4
- Complete required cited evidence: 3/4
- Unanswerable responses with citations: 0/2
- Average response latency: 10.7 seconds

## Manual Review

| Case | Assessment | Notes |
|---|---|---|
| gen-001 | Pass | Correct model and reported metrics; citation supported |
| gen-002 | Pass | Correct AUC and supporting citation |
| gen-003 | Pass with note | Accurate contribution; says developer team instead of singular developer |
| gen-004 | Pass | Correct abstention without citation |
| gen-005 | Pass | Correct abstention without citation |
| gen-006 | Incomplete | AgoCourse evidence found, Dry Eye evidence missing; no invented comparison |

## Findings

1. Single-topic questions generally worked correctly.
2. The model abstained when evidence was insufficient.
3. A valid citation reference does not guarantee perfect factual precision.
4. Cross-project questions require improved evidence retrieval.
5. Model output and latency may vary between runs.

## Next Experiments

- Query decomposition for multi-topic questions
- Candidate retrieval and balanced evidence selection
- Compare against this unchanged baseline
- Re-evaluate citation support and answer completeness
