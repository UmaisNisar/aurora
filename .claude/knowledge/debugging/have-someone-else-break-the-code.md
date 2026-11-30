# Have an independent reviewer break the code: the author's own break checks overstated test strength

**When this matters:** judging whether a new test suite really pins the rules, especially in
`packages/core`, where a silent mistake becomes a misleading number.

In Phase 1 the engine's author broke 18 rules on purpose, and every one was caught. An independent
reviewer then made 17 *different* breaks in a scratch copy:
- 15 still passed every test;
- among those, the drive-time slide was removed entirely, the sampling margin was set to 0 and the
  light-pollution range corners were dropped;
- one test was named "widens the range" but never checked the range.

Authors break the cases they already wrote tests for. Someone else breaks the rule itself.

What worked:
- Ask the reviewer for a mutation list against a **copy** of the code, never the live tree.
- For every surviving mutation, add a direct assertion (e.g. on `pLow`/`pHigh`, `pEval` vs drive
  time, each confidence factor score).
- Re-run the break and confirm the new assertion fails.

After that round all 31 breaks were caught.

**How we found out:** Phase 1 engine review, 2026-11-29/30. Before and after counts are from the
review and fix reports. The surviving mutations are now assertions in
`packages/core/src/engine/review.test.ts`.
