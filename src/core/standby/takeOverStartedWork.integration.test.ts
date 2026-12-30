import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { destination, move, oldHome, sh } from "../../../tests/helpers/homeMoveHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openDatabase } from "../storage/db";
import { TaskService } from "../tasks/taskService";
import { TaskWriter } from "../tasks/taskWriter";
import { STANDBY_COPY, STANDBY_DIR } from "./keeper";
import { readTakeOverAnswer, TakeOverHere, writeTakeOverAsk } from "./takeOver";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 30_000 });

/**
 * Intent: #2613. A takeover brought the record over and not the started
 * work: the task had no folder and no branch, and nobody was told. The whole
 * takeover from a kept copy, from the ask to its answer.
 */
it("a takeover brings a started task back at what it pushed, and its answer names the commits only the old computer has", async () => {
  const old = oldHome();
  const lives = join(scratchDir("infinitary-take-over-lives-"), "website.git");
  const worktreeDir = join(old.userData, "worktrees", "task-1");
  sh(old.project, "worktree", "add", "-q", worktreeDir, "fm/task-1");
  const commit = (message: string) => {
    sh(worktreeDir, "commit", "-q", "--allow-empty", "-m", message);
    return sh(worktreeDir, "rev-parse", "HEAD");
  };
  const pushed = commit("feat: draw the footer");
  sh(old.project, "clone", "-q", "--bare", old.project, lives);
  sh(old.project, "remote", "set-url", "origin", lives);
  const commits = [commit("fix: align the links"), commit("fix: the narrow width")];
  const before = openDatabase(old.userData);
  new TaskWriter({ db: before }).patch("task-1", {
    repoDir: old.project,
    worktreeDir,
    branch: "fm/task-1",
  });
  new TaskService({ db: before }).delivery.recordChangeEvidence("task-1", {
    headSha: pushed,
    unpushed: { pushed, head: commits[1] as string, commits },
  });
  before.close();

  // The copy that computer kept: the record, and no working copy.
  const workDir = scratchDir("infinitary-take-over-work-");
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  mkdirSync(copy, { recursive: true });
  for (const each of ["firstmate.db", "crewmates", "devices"])
    cpSync(join(old.userData, each), join(copy, each), { recursive: true });
  const to = destination();
  const { outgoing } = move(old, to);
  const where = { stream: randomUUID(), seq: 3, at: Date.now() };
  writeFileSync(join(workDir, STANDBY_DIR, "state.json"), JSON.stringify({ version: 1, ...where }));
  writeFileSync(
    join(workDir, STANDBY_DIR, "home.json"),
    JSON.stringify({ ...(await outgoing.takeOverFacts()), ...where, copies: [] }),
  );

  const here = new TakeOverHere({
    workDir,
    own: async () => ({ deviceId: "mini", name: "Mac mini" }),
    homeNumber: () => 1,
    inReach: () => false,
    firstMateHere: () => to.incoming.firstMateRunning(),
    filesOf: (id) => to.incoming.filesOf(id),
    arrive: (order) => to.incoming.takeOver(order),
    started: () => {},
    log: () => {},
  });
  onTestFinished(() => here.dispose());
  writeTakeOverAsk(workDir, { version: 1, id: randomUUID(), at: Date.now() });
  here.start();
  await vi.waitFor(
    () => expect(["started", "refused"]).toContain(readTakeOverAnswer(workDir)?.state),
    { timeout: 25_000 },
  );

  const answer = readTakeOverAnswer(workDir);
  expect(answer?.state).toBe("started");
  expect(answer?.text).toContain(
    `Some work is only on MacBook Pro: ${old.key} "Fix the footer" (2 unpushed commits).`,
  );
  const landed = openDatabase(to.homeData);
  const record = new TaskService({ db: landed }).get("task-1");
  landed.close();
  expect(record?.worktreeDir).toBe(join(to.homeData, "worktrees", "task-1"));
  expect(sh(record?.worktreeDir as string, "rev-parse", "HEAD")).toBe(pushed);
  // Merge stays held on the last reading the old home made.
  expect(record?.delivery?.unpushed?.commits).toEqual(commits);
});
