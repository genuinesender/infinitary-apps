# The checks of started work after a takeover

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/unpushedHold.bounded.test.ts` | real git: sixteen working copies, every case of what became of a task's folder, its crewmate's later commits and the pushed version, two looks each, at the run's own priority | 60 s |
| `src/core/homeMove/startedWork.bounded.test.ts` | real git: one takeover that brings back 44 started tasks, every case of where each was pushed, what was not, what stands at its folder and whether its project was cloned, at the run's own priority | 120 s |
| `src/core/standby/takeOverStartedWork.integration.test.ts` | real git: one takeover from a kept copy, its project cloned again and one started task's pushed branch brought back, at the run's own priority | 30 s |
