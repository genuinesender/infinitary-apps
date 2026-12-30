import type { BatchChange, BatchRecord } from "@shared/batches";
import { englishOf } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import { id, passed, REPO, type StandInPull, setup } from "../../../tests/helpers/batchesHarness";
import { BATCH_WORDS } from "./words";

/**
 * Outside issue #2971: the host merged a batch at an earlier version than the one the app held,
 * and the batch stayed open and stopped every later merge. Its task asks: "when the merged version
 * is one in open.earlier, settle the changes it carried, put the others back in line with their
 * approvals and end the batch"; "for a merged version the app does not know, hold the batch, say
 * so to the person and the first mate, and offer a way out"; "never put waiting changes on a pull
 * request that merged, and never send a rebuild to a version that did not merge".
 */

const change = (taskId: string, at: number): BatchChange => ({
  taskId,
  branch: `inf/${taskId}`,
  head: id(`${taskId} v1`),
  title: `fix(${taskId}): change ${taskId}`,
  body: `- ${taskId}.`,
  at,
});
const A = change("alpha", 1000);
const B = change("bravo", 2000);
const C = change("charlie", 3000);
const D = change("delta", 4000);
const WAITING = change("waiting", 5000);
const LATE = change("late", 7000);

type Home = ReturnType<typeof setup>;

/** The host merges #31 at the version it holds now, by hand on its page or from its own queue. */
function hostMerges(home: Home, { deletesBranch = false } = {}): string {
  home.host.land(31, "rebase");
  home.host.queued.delete(31);
  const pull = home.host.pulls.get(31) as StandInPull;
  if (deletesBranch) home.host.branches.delete(pull.branch);
  return pull.head;
}

/** Four approved changes on #31 with their checks passed, and one more waiting behind it. */
async function batchOfFour(opts: Parameters<typeof setup>[1] = {}): Promise<Home> {
  const home = setup(undefined, opts);
  for (const entry of [A, B, C, D]) home.approve(entry);
  await home.pass();
  await home.pass();
  expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta"]);
  await home.approve(WAITING);
  await home.pass();
  return home;
}

/** The person closes a member's task: its approval ends and its change leaves the batch. */
async function closes(home: Home, entry: BatchChange): Promise<void> {
  home.approvals.delete(entry.taskId);
  home.closedTasks.add(entry.taskId);
  await home.batches.withdraw(REPO, entry.taskId);
}

/** The record as an app that behaved otherwise saved it. */
function saved(home: Home, edit: (record: BatchRecord) => void): void {
  const record = structuredClone(home.record());
  edit(record);
  home.repos.recordBatch(REPO, record);
}

const receipts = (home: Home) => home.record().receipts.map((entry) => entry.taskId);
/** The changes #31 is kept as merged with; a closed task's receipt goes at the next pass. */
const mergedWith = (home: Home) =>
  (home.record().finished ?? [])
    .filter((batch) => batch.number === 31 && batch.outcome === "merged")
    .flatMap((batch) => batch.members.map((member) => member.taskId));
const pushedTo = (home: Home, branch: string) =>
  home.heard.pushes.filter((push) => push.branch === branch).length;

/**
 * #31 is over: it merged exactly `merged`, each open task's change has its receipt, nothing went up on its branch since `pushes`, and
 * the next batch is a new pull request of exactly `next`.
 */
async function ended(
  home: Home,
  want: { merged: string[]; next: string[]; branch: string; pushes: number },
): Promise<void> {
  for (let pass = 0; pass < 4; pass++) await home.pass();
  expect(mergedWith(home).sort()).toEqual([...want.merged].sort());
  expect(home.heard.settled.flat()).toEqual(expect.arrayContaining(want.merged));
  expect(receipts(home).sort()).toEqual(
    want.merged.filter((taskId) => !home.closedTasks.has(taskId)).sort(),
  );
  expect(pushedTo(home, want.branch)).toBe(want.pushes);
  expect(home.record().open?.number).toBe(32);
  expect(home.members().sort()).toEqual([...want.next].sort());
  expect(home.record().line).toEqual([]);
}

describe("a batch the host merged at an earlier version of its branch (#2971)", () => {
  it("settles all four changes of the merged version when one leaves and the host merges while the app combines again", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.whileCombining(() => hostMerges(home));
    await closes(home, D);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  // The report's record, saved by a version of the app that pushed the new combine after the
  // merge: the app holds the later version and `earlier` names the merged one, with no commits.
  it.each([
    ["at the next pass", async (_home: Home) => {}],
    ["after a restart", (home: Home) => home.restart()],
    [
      "a day later, with a new approval",
      async (home: Home) => {
        await home.approve(LATE);
        home.advance(24 * 60 * 60 * 1000);
      },
    ],
  ])("ends a batch already stuck on a later version, %s", async (name, later) => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    expect(home.members()).toEqual(["alpha", "bravo", "charlie"]);
    const pull = home.host.pulls.get(31) as StandInPull;
    const later3 = home.host.branches.get(branch) as string;
    const four = home.open().earlier?.[0]?.head as string;
    home.host.branches.set(branch, four);
    expect(hostMerges(home)).toBe(four);
    home.host.branches.set(branch, later3);
    expect(pull.head).toBe(four);
    saved(home, (record) => {
      if (record.open) delete record.open.earlierCommits;
    });
    const pushes = pushedTo(home, branch);
    await later(home);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: name.startsWith("a day") ? ["waiting", "late"] : ["waiting"],
      branch,
      pushes,
    });
  });

  it("settles the merged version and keeps a member's newer approval in line", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    const newer = { ...B, head: id("bravo v2") };
    home.whileCombining(() => hostMerges(home));
    await home.approve(newer);
    for (let pass = 0; pass < 4; pass++) await home.pass();
    expect(home.record().receipts.find((entry) => entry.taskId === "bravo")?.head).toBe(B.head);
    expect(pushedTo(home, branch)).toBe(pushes);
    expect(home.record().open?.number).toBe(32);
    expect(home.open().members.map(({ taskId, head }) => ({ taskId, head }))).toContainEqual({
      taskId: "bravo",
      head: newer.head,
    });
  });

  it("settles it when the host read the batch behind and merged it during the new combine", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.whileCombining(() => hostMerges(home));
    home.host.report([passed("build")]);
    home.host.ready("behind");
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  it("sends a cut push no more once the pull request merged without it", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    const pushes = pushedTo(home, branch);
    home.cutPushes("lost", "lost", "lost");
    await closes(home, D);
    await home.pass();
    hostMerges(home);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes,
    });
  });

  it.each([false, true])(
    "settles it when GitHub's merge queue merged during the combine (branch deleted: %s)",
    async (deletesBranch) => {
      const home = await batchOfFour();
      const { branch } = home.open();
      home.host.mergeQueue = true;
      home.host.report([passed("build")]);
      home.host.ready("clean");
      await home.pass();
      expect(home.open().queued).toBe(home.open().head);
      const pushes = pushedTo(home, branch);
      home.whileCombining(() => hostMerges(home, { deletesBranch }));
      await closes(home, D);
      await ended(home, {
        merged: ["alpha", "bravo", "charlie", "delta"],
        next: ["waiting"],
        branch,
        pushes,
      });
    },
  );

  it("puts a change only the later version carried back in line with its approval", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    const three = home.open().head;
    // The host merges the version of four, then a repair's version adds nothing; a change that
    // joined after the merged version goes back in front of the line.
    const four = home.open().earlier?.[0]?.head as string;
    saved(home, (record) => {
      if (!record.open) return;
      const joined = record.line.find((entry) => entry.taskId === "waiting") as BatchChange;
      record.line = [];
      record.open.members.push({ ...joined, commit: id("waiting combined") });
    });
    home.host.branches.set(branch, four);
    hostMerges(home);
    home.host.branches.set(branch, three);
    await ended(home, {
      merged: ["alpha", "bravo", "charlie", "delta"],
      next: ["waiting"],
      branch,
      pushes: pushedTo(home, branch),
    });
  });

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    "puts no waiting change on the merged pull request once every member left (paused: %s, host refuses the close: %s)",
    async (paused, refuses) => {
      const home = await batchOfFour();
      const { branch } = home.open();
      const pushes = pushedTo(home, branch);
      hostMerges(home);
      if (refuses) home.host.closeRefusal = "Validation Failed";
      if (paused) await home.batches.control(REPO, { control: "pause" });
      for (const entry of [A, B, C, D]) await closes(home, entry);
      await home.pass();
      if (paused) await home.batches.control(REPO, { control: "resume" });
      home.host.closeRefusal = undefined;
      await ended(home, {
        merged: ["alpha", "bravo", "charlie", "delta"],
        next: ["waiting"],
        branch,
        pushes,
      });
    },
  );

  it("records the merge when Stop finds the pull request merged at an earlier version", async () => {
    const home = await batchOfFour();
    const { branch } = home.open();
    await closes(home, D);
    await home.pass();
    const three = home.open().head;
    home.host.branches.set(branch, home.open().earlier?.[0]?.head as string);
    hostMerges(home);
    home.host.branches.set(branch, three);
    await home.batches.control(REPO, { control: "stop", head: three });
    expect(receipts(home).sort()).toEqual(["alpha", "bravo", "charlie", "delta"]);
    expect(home.record().open).toBeUndefined();
    expect(home.record().line.map((entry) => entry.taskId)).toEqual(["waiting"]);
  });

  it("tells no waiting change to rebuild on a version that did not merge", async () => {
    const home = await batchOfFour({ rebuilding: true });
    home.clashingOpen.add(WAITING.head);
    home.whileCombining(() => hostMerges(home));
    await closes(home, D);
    for (let pass = 0; pass < 4; pass++) await home.pass();
    const merged = (home.host.pulls.get(31) as StandInPull).head;
    expect(home.heard.rebuilds.filter((told) => told.on !== merged)).toEqual([]);
  });
});

describe("a batch the host merged at a version the app does not know (#2971)", () => {
  /** Someone pushes a commit of their own to the batch's branch and merges that. */
  async function mergedByHand(): Promise<{ home: Home; merged: string; pushes: number }> {
    const home = await batchOfFour();
    const pushes = pushedTo(home, home.open().branch);
    const merged = id("a commit pushed by hand");
    home.host.carried.set(merged, [
      ...(home.host.carried.get(home.open().head) ?? []),
      { sha: merged, title: "a commit pushed by hand" },
    ]);
    home.host.branches.set(home.open().branch, merged);
    hostMerges(home);
    await home.pass();
    return { home, merged, pushes };
  }

  it("holds the batch, records no change as merged, and tells the person and the first mate", async () => {
    const { home, merged, pushes } = await mergedByHand();
    const { branch } = home.open();
    for (let pass = 0; pass < 5; pass++) await home.pass();
    expect(home.open().hold).toMatchObject({ reason: "merge-way", mergedUnknown: true });
    expect(receipts(home)).toEqual([]);
    expect(home.heard.settled).toEqual([]);
    expect(pushedTo(home, branch)).toBe(pushes);
    expect(new Set(home.heard.mergedUnknown)).toEqual(new Set([merged]));
    const told = home.heard.notes.map((note) => englishOf(note));
    expect(told.filter((line) => line.includes("a version Infinitary does not know"))).toHaveLength(
      1,
    );
  });

  it("puts every change back in line for a new pull request on Try again", async () => {
    const { home, pushes } = await mergedByHand();
    const { branch, head } = home.open();
    expect(await home.batches.answer(REPO, { action: "try-again", head })).toBeUndefined();
    await home.pass();
    expect(home.record().open?.number).toBe(32);
    expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta", "waiting"]);
    expect(receipts(home)).toEqual([]);
    expect(pushedTo(home, branch)).toBe(pushes);
  });

  it("refuses to send changes back, naming Try again, and says Stop left it held", async () => {
    const { home } = await mergedByHand();
    const { head } = home.open();
    const back = await home.batches.answer(REPO, {
      action: "send-back",
      head,
      changes: [{ taskId: A.taskId, reason: "not yet" }],
    });
    expect(back).toEqual(BATCH_WORDS.mergedUnknownSendBack);
    await home.batches.control(REPO, { control: "stop", head });
    expect(home.open().hold).toMatchObject({ mergedUnknown: true });
    expect(home.members()).toEqual(["alpha", "bravo", "charlie", "delta"]);
  });
});
