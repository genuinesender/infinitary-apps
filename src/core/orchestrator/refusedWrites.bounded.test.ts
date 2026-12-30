import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { refuseWrites } from "../../../tests/helpers/refusedWrites";
import type { PiModelRef } from "../routing/routingEngine";
import { Ticker } from "./ticker";

/**
 * Outside issue #2718: with a full disk, a task went on saying it ran or was
 * starting with no crewmate behind it, and neither a stop nor a message ended
 * that. Whichever write of a start or of a turn's end the disk refuses - each
 * one alone, and that one with every later one until there is space - the task
 * ends at rest, in line, working or closed, and a finished turn keeps its report.
 */
const MINUTE = 60_000;
const CLAUDE: PiModelRef = { provider: "anthropic-claude", id: "claude-fable-5" };
const REPORT = "The fix is in and the checks pass.";
const DIED = "Claude Code process exited with code 1";

fakeCrewTimersEachTest();

const open: Array<() => void> = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
  vi.restoreAllMocks();
});

function world() {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const sessions: FakeCrewmate[] = [];
  let id = "";
  const crew = setup(fakeCrewmate(), {
    routedModel: CLAUDE,
    open: async (spec) => {
      const crewmate = fakeCrewmate({
        sessionId: `s${sessions.length + 1}`,
        resume: (spec.shape.turns === "rolling" ? spec.shape.record.resume : undefined) ?? {
          backend: "pi",
          sessionFile: `/tmp/refused-s${sessions.length + 1}.jsonl`,
        },
        model: spec.model ?? CLAUDE,
      });
      // A real session's abort ends the prompt it runs, and does nothing when it runs none.
      crewmate.abort = async (failure?: string) => {
        crewmate.aborts.push(failure);
        if (!crewmate.isStreaming()) return;
        crewmate.emit({ type: "turn_end", taskId: id });
        crewmate.settle();
      };
      sessions.push(crewmate);
      return crewmate;
    },
  });
  const disk = refuseWrites(crew.db);
  const ticker = new Ticker({ timers: { repeat: () => 0, cancel: () => {} } });
  crew.supervisor.watch.startWatchdog(ticker, () => () => {});
  open.push(() => {
    disk.restore();
    crew.supervisor.watch.stopWatchdog();
  });
  const settle = async (times = 4) => {
    for (let n = 0; n < times; n += 1) await tick();
  };
  return {
    ...crew,
    disk,
    settle,
    live: () => {
      const last = sessions.at(-1);
      if (!last) throw new Error("no session opened");
      return last;
    },
    record: () => {
      const record = crew.tasks.get(id);
      if (!record) throw new Error("the task is gone");
      return record;
    },
    prompts: () => sessions.flatMap((session) => session.promptCalls),
    heard: () => [
      ...sessions.flatMap((session) => session.promptCalls),
      ...sessions.flatMap((session) => session.steers.map((steer) => steer.text)),
    ],
    get id() {
      return id;
    },
    set id(value: string) {
      id = value;
    },
    /** The app's own once-a-minute passes. */
    async minutes(count: number) {
      for (let n = 0; n < count; n += 1) {
        vi.setSystemTime(Date.now() + MINUTE);
        ticker.tick();
        await settle(2);
      }
    },
  };
}
type World = ReturnType<typeof world>;

/** What is wrong with where the task stands, or undefined: its record and its crewmate must agree. */
function stuck(w: World): string | undefined {
  const record = w.tasks.get(w.id);
  if (record?.status === "open" && w.tasks.starts.startAttemptOf(w.id)) return "shows Starting";
  if (record?.status !== "active") return undefined;
  const runtime = w.supervisor["tasks"].get(w.id);
  const says = record.activity === "running" || record.activity === "starting";
  if (!runtime) return says ? `says ${record.activity} with no crewmate` : undefined;
  const works = runtime.session?.isStreaming() === true;
  if (runtime.turn.busy && !works) return "a turn with nothing running it";
  if (says !== works) return `says ${record.activity} with a session ${works ? "at work" : "idle"}`;
  return undefined;
}

/** What the crew's own list says of its stall, as the first mate reads it. */
const stalled = (w: World) => w.supervisor.facts.crewStatus(w.id)[0]?.stalled;

const queued = async (w: World) => {
  const made = await w.supervisor.intake.commission({
    title: "Fix the test",
    intent: intentOf("fix it"),
    startAfter: { at: Date.now() + 60 * MINUTE },
  });
  w.id = made.taskId;
  await w.settle(1);
};

/** The three ways a start begins, each from its claim to its first prompt. */
const START = {
  "a new task": {
    go: async (w) => {
      const made = await w.supervisor.intake.commission({
        title: "Fix the test",
        intent: intentOf("fix it"),
      });
      w.id = made.taskId;
    },
  },
  "a queued task whose wait ended": {
    before: async (w) => {
      await queued(w);
      vi.setSystemTime(Date.now() + 60 * MINUTE + 1);
    },
    go: (w) => w.supervisor.watch.sweepGates(Date.now()),
  },
  "a pressed Start": {
    before: queued,
    go: (w) => w.supervisor.hostOps.runTaskOp(w.id, "start-task"),
  },
} satisfies Record<string, { before?: (w: World) => Promise<void>; go: (w: World) => unknown }>;

const started = async (w: World) => {
  await START["a new task"].go(w);
  await w.settle();
};

/** How a turn ends; `reports` says it finished its work. */
const END: Record<
  string,
  { before?: (w: World) => Promise<void>; go: (w: World) => void; reports?: true; dies?: true }
> = {
  "a report": {
    reports: true,
    go: (w) => {
      w.live().emit({ type: "assistant_delta", taskId: w.id, text: REPORT });
      w.live().emit({ type: "turn_end", taskId: w.id });
      w.live().finishPrompt();
    },
  },
  "a report of a turn its client began": {
    reports: true,
    before: async (w) => {
      w.live().emit({ type: "turn_end", taskId: w.id });
      w.live().finishPrompt();
      await w.settle();
      w.live().emit({ type: "continuation_started" });
      await w.settle(1);
    },
    go: (w) => {
      w.live().emit({ type: "assistant_delta", taskId: w.id, text: REPORT });
      w.live().emit({ type: "turn_end", taskId: w.id });
      w.live().emit({ type: "continuation_ended" });
    },
  },
  "a provider's failure": {
    go: (w) => {
      w.live().emit({ type: "turn_failed", taskId: w.id, error: "API Error: 529 overloaded" });
      w.live().emit({ type: "turn_end", taskId: w.id });
      w.live().finishPrompt();
    },
  },
  "its client's death": { dies: true, go: (w) => w.live().failPrompt(DIED) },
};

const attempt = async (go: () => unknown) => {
  try {
    await go();
  } catch {
    // Its caller is told; what the task is left as is what these cases read.
  }
};

/** What the one who asked was refused with, or undefined when it was taken. */
const said = async (go: () => unknown): Promise<unknown> => {
  try {
    await go();
    return undefined;
  } catch (caught) {
    return caught;
  }
};

/** Runs `check` for each commit `act` makes: refused alone, and refused with every later one. */
async function eachRefusal(
  before: (w: World) => Promise<void>,
  act: (w: World) => unknown,
  check: (w: World, at: string) => Promise<void>,
) {
  const counted = world();
  await before(counted);
  counted.disk.arm();
  await attempt(() => act(counted));
  await counted.settle();
  const commits = counted.disk.seen.commits;
  counted.disk.restore();
  expect(commits).toBeGreaterThan(0);
  const wrong: string[] = [];
  for (let n = 1; n <= commits; n += 1)
    for (const to of [n, Number.POSITIVE_INFINITY]) {
      const w = world();
      const at = `write ${n} of ${commits}${to === n ? " alone" : " and all after it"}`;
      await before(w);
      w.disk.arm(n, to);
      await attempt(() => act(w));
      await w.settle();
      expect(w.disk.seen.refused, at).toBeGreaterThan(0);
      try {
        await check(w, at);
      } catch (caught) {
        wrong.push(`${at}: ${caught instanceof Error ? caught.message.split("\n")[0] : caught}`);
      }
      w.disk.restore();
    }
  expect(wrong).toEqual([]);
}

/** The disk has space again and the regular passes run. */
const recovers = async (w: World) => {
  w.disk.clear();
  await w.minutes(3);
};

const WAYS: Record<string, { go: (w: World) => unknown; holds: (w: World) => void }> = {
  "a stop": {
    go: (w) => w.supervisor.sessions.interruptCrewmate(w.id, "interrupt"),
    holds: () => {},
  },
  "a cancel": {
    go: (w) => w.supervisor.sessions.interruptCrewmate(w.id, "cancel"),
    holds: (w) => {
      if (!w.tasks.isClosed(w.record())) throw new Error("the cancel did not close it");
    },
  },
  "a message": {
    go: (w) => w.supervisor.steer.steerCrewmate(w.id, "are you there?", "captain"),
    holds: (w) => {
      const record = w.record();
      const waits = w.inbox.allFor(w.id).length > 0;
      if (!w.heard().some((text) => text.includes("are you there?")) && !waits)
        throw new Error(`the message was lost (${record.status})`);
    },
  },
};

describe("a write of a crewmate's record the disk refuses", () => {
  for (const [name, start] of Object.entries(START))
    it(`never leaves ${name} starting with no crewmate`, async () => {
      await eachRefusal(
        async (w) => ("before" in start ? start.before(w) : undefined),
        start.go,
        async (w) => {
          // Its caller was refused after the record was made: the task is there all the same.
          w.id ||= w.tasks.listLive()[0]?.id ?? "";
          if (!w.id) return;
          const cut = w.record().status === "active" && w.prompts().length === 0;
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          // The disk refused the app's own record: that is never the work's failure.
          expect(w.record().closedReason ?? null).toBeNull();
          // A start or first turn the refusal ended is told once, whichever of the two it was.
          expect(w.ops).toHaveLength(cut ? 1 : Math.min(w.ops.length, 1));
        },
      );
    });

  for (const [name, end] of Object.entries(END))
    it(`never leaves a task running after ${name}`, async () => {
      await eachRefusal(
        async (w) => {
          await started(w);
          await end.before?.(w);
        },
        end.go,
        async (w) => {
          const asked = w.prompts().length;
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          const record = w.record();
          if (end.reports) {
            // Finished work is neither done again nor closed as failed, and its report is read.
            expect(record.closedReason ?? null).toBeNull();
            expect(
              w.tasks
                .timeline(w.id)
                .map((e) => e.text)
                .join("\n"),
            ).toContain(REPORT);
            expect(w.prompts().length - asked).toBe(0);
            expect(w.ops.filter((op) => op.includes(REPORT))).toHaveLength(1);
          }
          if (end.dies) {
            expect(record.closedReason).toBe("failed");
            expect(w.ops.some((op) => op.includes(DIED))).toBe(true);
          }
        },
      );
    });

  for (const [way, { go, holds }] of Object.entries(WAYS)) {
    it(`answers ${way} to a start the disk refuses, during the refusal or once it is over`, async () => {
      for (const during of [true, false])
        await eachRefusal(queued, START["a pressed Start"].go, async (w) => {
          if (!during) w.disk.clear();
          const told = await said(() => go(w));
          await w.settle();
          await recovers(w);
          expect(stuck(w)).toBeUndefined();
          if (told === undefined) holds(w);
        });
    });

    it(`answers ${way} to a task left running with no crewmate`, async () => {
      const w = world();
      await started(w);
      await w.supervisor.sessions.stopRuntime(w.id);
      expect(stuck(w)).toBe("says running with no crewmate");
      expect(await said(() => go(w))).toBeUndefined();
      await w.settle();
      // A message waits for the pass, which looks twice: a start can stand between two of its steps.
      if (way === "a message") await w.minutes(2);
      expect(stuck(w)).toBeUndefined();
      holds(w);
    });

    for (const [name, end] of Object.entries(END).filter(([, one]) => !one.dies))
      it(`answers ${way} after ${name}, during the refusal or once it is over`, async () => {
        for (const during of [true, false])
          await eachRefusal(
            async (w) => {
              await started(w);
              await end.before?.(w);
            },
            end.go,
            async (w) => {
              if (!during) w.disk.clear();
              const refused = await said(() => go(w));
              await w.settle();
              await recovers(w);
              expect(stuck(w)).toBeUndefined();
              // Whoever sent it was told, or it took.
              if (refused === undefined) holds(w);
              else if (way !== "a message" || !during) throw refused;
            },
          );
      });
  }

  for (const [name, end] of Object.entries(END))
    it(`holds and tries no more the longer the disk refuses ${name}`, async () => {
      const w = world();
      await started(w);
      await end.before?.(w);
      w.disk.arm(1, Number.POSITIVE_INFINITY);
      end.go(w);
      await w.settle();
      const held = () =>
        [...w.supervisor["unsaved"]["waiting"].values()].reduce((sum, one) => sum + one.length, 0);
      const triedIn = async (minutes: number) => {
        const before = w.disk.seen.refused;
        await w.minutes(minutes);
        return w.disk.seen.refused - before;
      };
      await w.minutes(10);
      const early = { held: held(), tried: await triedIn(10) };
      expect(early.held).toBeGreaterThan(0);
      await w.minutes(100);
      expect(held()).toBeLessThanOrEqual(early.held);
      expect(await triedIn(10)).toBeLessThanOrEqual(early.tried);
      await recovers(w);
      expect(stuck(w)).toBeUndefined();
      if (end.reports) expect(w.ops.filter((op) => op.includes(REPORT))).toHaveLength(1);
    });

  it("ends a task left running with no crewmate on the regular pass", async () => {
    const w = world();
    await started(w);
    // A turn with no message of ours leaves nothing that would start the next one.
    await END["a report of a turn its client began"]?.before?.(w);
    await w.supervisor.sessions.stopRuntime(w.id);
    await w.minutes(2);
    expect(stuck(w)).toBeUndefined();
    expect(w.ops.filter((op) => op.includes("could not save its record"))).toHaveLength(1);
    expect(stalled(w)).toBeDefined();
  });
});
