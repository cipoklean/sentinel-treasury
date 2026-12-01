import test from "node:test";
import assert from "node:assert/strict";
import {
  createKillController,
  runKillRound,
  type KillStep,
} from "./kill.js";

type MockBehavior = {
  alreadyDone?: boolean;
  failRun?: boolean;
  failStateCheck?: boolean;
};

function mockStep(name: string, behavior: MockBehavior = {}) {
  const calls = { isDone: 0, run: 0 };
  const step: KillStep = {
    name,
    async isDone() {
      calls.isDone++;
      if (behavior.failStateCheck) throw new Error("state check failed");
      return behavior.alreadyDone ?? false;
    },
    async run() {
      calls.run++;
      if (behavior.failRun) throw new Error("broadcast failed");
      return "tx-hash";
    },
  };
  return { step, calls };
}

function silentLog() {
  return { log() {}, error() {} };
}

test("runs every pending step once and completes", async () => {
  const a = mockStep("a");
  const b = mockStep("b");

  const round = await runKillRound([a.step, b.step], silentLog());

  assert.equal(round.ok, true);
  assert.equal(a.calls.run, 1);
  assert.equal(b.calls.run, 1);
  assert.deepEqual(
    round.results.map((result) => result.status),
    ["done", "done"],
  );
});

test("skips an already-done step without broadcasting", async () => {
  const a = mockStep("a", { alreadyDone: true });

  const round = await runKillRound([a.step], silentLog());

  assert.equal(round.ok, true);
  assert.equal(a.calls.run, 0);
  assert.equal(round.results[0].status, "skipped");
  assert.equal(round.results[0].detail, "already done");
});

test("continues with later steps after one broadcast fails", async () => {
  const failing = mockStep("failing", { failRun: true });
  const later = mockStep("later");

  const round = await runKillRound([failing.step, later.step], silentLog());

  assert.equal(round.ok, false);
  assert.equal(round.results[0].status, "failed");
  assert.equal(later.calls.run, 1);
  assert.equal(round.results[1].status, "done");
});

test("does not broadcast when the state check fails", async () => {
  const broken = mockStep("broken", { failStateCheck: true });

  const round = await runKillRound([broken.step], silentLog());

  assert.equal(round.ok, false);
  assert.equal(broken.calls.run, 0);
  assert.equal(round.results[0].status, "failed");
  assert.match(round.results[0].detail, /^state check failed:/);
});

test("controller retries twice, halts, and stops calling steps", async () => {
  const failing = mockStep("failing", { failRun: true });
  const controller = createKillController(3, silentLog());

  assert.equal(await controller.tick([failing.step]), "retry");
  assert.equal(await controller.tick([failing.step]), "retry");
  assert.equal(await controller.tick([failing.step]), "halted");
  assert.equal(failing.calls.isDone, 3);
  assert.equal(failing.calls.run, 3);

  assert.equal(await controller.tick([failing.step]), "halted");
  assert.equal(failing.calls.isDone, 3);
  assert.equal(failing.calls.run, 3);
});

test("completed steps are skipped when a later round retries", async () => {
  let aDone = false;
  let bDone = false;
  let bAttempts = 0;
  const lines: string[] = [];
  const recorder = {
    log(line: string) { lines.push(line); },
    error(line: string) { lines.push(line); },
  };

  const a: KillStep = {
    name: "a",
    async isDone() { return aDone; },
    async run() {
      aDone = true;
      return "a-tx";
    },
  };
  const b: KillStep = {
    name: "b",
    async isDone() { return bDone; },
    async run() {
      bAttempts++;
      if (bAttempts === 1) throw new Error("temporary failure");
      bDone = true;
      return "b-tx";
    },
  };
  const controller = createKillController(3, recorder);

  assert.equal(await controller.tick([a, b]), "retry");
  assert.equal(await controller.tick([a, b]), "completed");

  assert.equal(bAttempts, 2);
  assert.ok(
    lines.includes("[guardian] kill a: skipped already done"),
    "round two should skip step a after it succeeded in round one",
  );
});

test("reset permits kill rounds after a halt", async () => {
  const failing = mockStep("failing", { failRun: true });
  const controller = createKillController(1, silentLog());

  assert.equal(await controller.tick([failing.step]), "halted");
  assert.equal(failing.calls.run, 1);

  controller.reset();

  assert.equal(await controller.tick([failing.step]), "halted");
  assert.equal(failing.calls.run, 2);
});
