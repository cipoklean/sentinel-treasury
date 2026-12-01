export interface KillStep { name: string; isDone: () => Promise<boolean>; run: () => Promise<string> }
export type KillStepStatus = "skipped" | "done" | "failed";
export interface KillStepResult { name: string; status: KillStepStatus; detail: string }
type Log = Pick<Console, "log" | "error">;

export async function runKillRound(steps: KillStep[], log: Log = console): Promise<{ ok: boolean; results: KillStepResult[] }> {
  const results: KillStepResult[] = [];
  for (const step of steps) {
    let result: KillStepResult;
    try {
      if (await step.isDone()) {
        result = { name: step.name, status: "skipped", detail: "already done" };
      } else {
        try {
          result = { name: step.name, status: "done", detail: await step.run() };
        } catch (e) {
          result = { name: step.name, status: "failed", detail: e instanceof Error ? e.message : String(e) };
        }
      }
    } catch (e) {
      result = { name: step.name, status: "failed", detail: `state check failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    results.push(result);
    log.log(`[guardian] kill ${result.name}: ${result.status} ${result.detail}`);
  }
  return { ok: results.every((r) => r.status !== "failed"), results };
}

export const KILL_MAX_FAILED_ROUNDS = 3;
export type KillTick = "completed" | "retry" | "halted";

export function createKillController(maxFailedRounds = KILL_MAX_FAILED_ROUNDS, log: Log = console) {
  let failures = 0;
  return {
    get failedRounds() { return failures; },
    reset() { failures = 0; },
    async tick(steps: KillStep[]): Promise<KillTick> {
      if (failures >= maxFailedRounds) {
        log.error("[guardian] !!! KILL SWITCH HALTED — human action required; no further kill broadcasts from this process");
        return "halted";
      }
      const round = await runKillRound(steps, log);
      if (round.ok) { failures = 0; return "completed"; }
      failures++;
      const names = round.results.filter((r) => r.status === "failed").map((r) => r.name).join(", ");
      if (failures >= maxFailedRounds) {
        log.error(`[guardian] !!! KILL SWITCH HALTED after ${maxFailedRounds} failed rounds — no further kill broadcasts from this process\nfailed steps: ${names}\nfinish by hand: npx tsx scripts/aa.ts revoke; pnpm window open; npx tsx --env-file=.env scripts/ops.ts pause true; agent window: let it expire (≤17,280 blocks) or close it from guardian code`);
        return "halted";
      }
      log.error(`[guardian] kill round ${failures}/${maxFailedRounds} failed (${names}); retrying after the poll interval`);
      return "retry";
    },
  };
}
