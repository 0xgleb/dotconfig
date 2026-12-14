# Quantitative research

1. **Start with a falsifiable hypothesis.** Results discovered first and
   explained afterward are not evidence.
2. **Time and information sets are part of the model.** No future, revised, or
   contemporaneously unavailable data may influence a decision.
3. **Model selection consumes evidence.** Repeated trials, feature searches,
   parameter sweeps, and survivor filtering require honest validation.
4. **Point estimates are not decision rules.** Uncertainty, sensitivity,
   calibration, and regime behavior must be explicit.
5. **Statistical edge must survive implementation.** Costs, latency, liquidity,
   capacity, missing data, resets, and operational constraints are part of the
   model.
6. **Allocation is joint.** Portfolio, provider, project, or strategy
   allocations must be evaluated together rather than as isolated opportunities.

## Reconstruct the research design

Identify:

- hypothesis and explicit falsifier;
- decision variable, objective, constraints, and benchmark;
- observation time, information set, target, and evaluation horizon;
- dataset construction, chronology, missing/revised data, and universe;
- train, validation, test, walk-forward, and model-selection process;
- estimator assumptions, effective sample size, uncertainty, and calibration;
- costs, capacity, implementation, and portfolio/resource interactions.

## Defects to avoid

- Unfalsifiable or post-hoc hypotheses.
- Look-ahead, target leakage, revised-data leakage, survivorship, or selection
  bias.
- In-sample tuning presented as out-of-sample evidence.
- Repeated search or multiple testing with no honest holdout, walk-forward,
  correction, or trial accounting.
- Weak effective sample size or invalid independence, stationarity, or
  distribution assumptions.
- Statistical significance without effect size, uncertainty, or decision
  relevance.
- No confidence interval, forecast calibration, sensitivity analysis, or
  parameter stability evidence.
- Performance dependent on one regime, structural break, start date, benchmark,
  or narrow parameter point.
- Ignored transaction, financing, borrow, slippage, latency, liquidity, or
  capacity costs.
- For a resource model, ignored reset revisions, allowance bumps, provider/pool
  separation, expiry, queueing, or priority constraints.
- Optimizer allocations dominated by estimation error, concentration, unstable
  covariance, or missing constraints.
- A strategy/model recommendation with no baseline and no test that could reject
  it.
