+  asks for the Expo app built and run against this branch. It builds: `npm
+  install` resolved 526 packages (the repo has no lockfile), `npx expo export
+  --platform android` wrote a 5.7 MB Hermes bundle, and `npm run typecheck`
+  exits 0 now that `tsconfig.json` stops pulling the Deno trees in. What cannot
+  happen here is the run: this environment has no device, no emulator and no
+  Android runtime, so no screen has ever been driven by this app. Recorded as an
+  environment limitation rather than rounded up; `android-apk.yml` is the route
+  to a real device.
+- 2026-12-02 — Phase 1 step 1 done: the loop skeleton. `_shared/agent/loop.ts`
+  exports `runAgentLoop()`. Each step re-reads the run (so a Stop pressed
+  elsewhere wins), builds the system prompt from `rulesPrompt()` plus identity,
+  working notes and the output contract, and calls `guardModelCall` before the
+  model (run step and token caps, then today's spend against the daily cap). It
+  logs one `model` step and one `tool` step per call, executes tools only through
+  the registry with its approval gate, caps a tool result at 4000 characters
+  before re-sending it, and ends `done`, `failed`, or `stopped` with
+  `step_cap` / `token_cap` / `daily_cap` / `run_closed`. A `daily_cap` refusal
+  from the ledger after the guard allowed the step stops the run the same way,
+  and so does a kill-switch refusal. 14 offline tests; suite 188 passed, 0
+  failed; `deno check` clean on the new files. Not done in this step by design:
+  approvals do not pause a run yet (a refused send or spend is logged and handed
+  back to the model), and planning, compaction, a real model adapter (no
+  `NIM_API_KEY`) and the repeated-action detector are later steps. Next action:
+  step 2, approval gating.
