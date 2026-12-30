import { capWithOverflow } from "../overflow";
import type { TaskRecord } from "../storage/taskRecords";
import type { CrewCore } from "./crewCore";
import type { TaskRuntime } from "./crewRuntime";

/** SQLite's answers that pass with time: a full or failing disk, a locked or read-only file. */
const REFUSED = /^SQLITE_(FULL|IOERR|BUSY|LOCKED|READONLY|CANTOPEN|NOMEM|PROTOCOL)/;

/** Whether the disk refused a write of the record, rather than the write being wrong. */
export function refusedWrite(caught: unknown): boolean {
  const code = caught instanceof Error ? (caught as { code?: unknown }).code : undefined;
  return typeof code === "string" && REFUSED.test(code);
}

function wordsOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** What waits for a task's record to take writes again, in the order it is tried. */
type Waiting = {
  /** `end` is a finished turn, `close` the task's own end; any other name is a step of its own. */
  what: string;
  task?: TaskRuntime;
  write: () => void;
};

/**
 * The writes a crewmate's record refused (docs/architecture.md, "A refused
 * write of a crewmate's record"; outside issue #2718): a full disk can refuse
 * any one of them, and the turn, start or close it belongs to must still end.
 * What was refused stays whole here and is tried again on every pass, in its
 * order, and a record left saying it runs with no crewmate behind it is ended.
 * Shares the crew's state through `CrewCore`.
 */
export class UnsavedWrites {
  private readonly waiting = new Map<string, Waiting[]>();
  /** Records the pass before saw running with nothing behind them. */
  private unbacked = new Set<string>();

  constructor(private readonly core: CrewCore) {}

  /** Whether something of this task still waits to be written; `what` names one kind. */
  waits(taskId: string, what?: string): boolean {
    const held = this.waiting.get(taskId);
    return held !== undefined && (what === undefined || held.some((entry) => entry.what === what));
  }

  /**
   * Runs one step that writes. Refused, it waits here and is tried again, so
   * the steps after it still run; true when it went through. A step that fails
   * any other way would fail again, so it is named in the log and left.
   */
  attempt(taskId: string, what: string, write: () => void): boolean {
    try {
      write();
      return true;
    } catch (caught) {
      console.warn(`[crew] ${taskId}: ${what} was not saved: ${wordsOf(caught)}`);
      if (refusedWrite(caught)) this.hold(taskId, { what, write });
      return false;
    }
  }

  /** `attempt` for a step that settles later. */
  async attemptLater(taskId: string, what: string, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (caught) {
      console.warn(`[crew] ${taskId}: ${what} was not saved: ${wordsOf(caught)}`);
      if (refusedWrite(caught))
        this.hold(taskId, { what, write: () => void this.attemptLater(taskId, what, write) });
    }
  }

  /** Keeps a refused write for the next try. */
  hold(taskId: string, entry: Waiting): void {
    const held = this.waiting.get(taskId) ?? [];
    const at = held.findIndex(({ what }) => what === entry.what);
    // The same turn or close asked again replaces itself; two other steps are two writes.
    if (at >= 0 && (entry.what === "end" || entry.what === "close")) held[at] = entry;
    else held.push(entry);
    this.waiting.set(taskId, held);
  }

  /**
   * Saves a finished turn: `end` writes all of it in one commit and answers
   * what follows once it is saved. Refused, the turn stays as it was, rows and
   * report included, so the next try saves the same end; it never runs again.
   */
  saveEnd(task: TaskRuntime, end: () => () => void, lost = false): void {
    const putBack = keepTurn(task);
    let then: () => void;
    try {
      then = this.core.options.tasks.together(end);
    } catch (caught) {
      putBack();
      if (refusedWrite(caught)) {
        console.warn(`[crew] ${task.id}: its finished turn waits to be saved: ${wordsOf(caught)}`);
        this.hold(task.id, { what: "end", task, write: () => this.saveEnd(task, end, lost) });
      } else if (lost) {
        // Not even the plain end can be written: the crewmate goes, and the pass ends its record.
        console.error(`[crew] ${task.id}: its turn could not be ended:`, caught);
        this.core.sessions.releaseSession(task, true);
        this.core.tasks.delete(task.id);
      } else this.turnLost(task, caught);
      return;
    }
    then();
  }

  /**
   * Tries what waits for a task again, in order; what is refused again keeps
   * what stands behind it waiting too.
   */
  retry(taskId: string): void {
    const held = this.waiting.get(taskId);
    if (!held) return;
    for (const [at, entry] of held.entries()) {
      const behind = held.slice(at + 1);
      if (behind.length > 0) this.waiting.set(taskId, behind);
      else this.waiting.delete(taskId);
      // A crewmate let go meanwhile took its unsaved turn with it.
      if (entry.task && this.core.tasks.get(taskId) !== entry.task) continue;
      this.attempt(taskId, entry.what, entry.write);
      const now = this.waiting.get(taskId) ?? [];
      const again = now.slice(behind.length);
      if (again.length === 0) continue;
      this.waiting.set(taskId, [...again, ...now.slice(0, behind.length)]);
      return;
    }
  }

  /** Tries a task's refused writes again before a message, a stop or the pass reads where it stands. */
  settle(taskId: string): void {
    // Its client goes on by itself: what it says joins the unsaved turn, whose end saves both.
    if (this.waits(taskId, "end") && this.core.tasks.get(taskId)?.session?.isStreaming()) return;
    this.retry(taskId);
  }

  /** The regular pass: every refused write again, then the records with no crewmate behind them. */
  pass(): void {
    for (const taskId of [...this.waiting.keys()]) this.settle(taskId);
    const seen = new Set<string>();
    for (const record of this.core.options.tasks.listActive()) {
      if (!this.leftRunning(record)) continue;
      // A start or an open can stand between two of its steps, so one look proves nothing.
      if (this.unbacked.has(record.id)) this.endLeft(record.id);
      else seen.add(record.id);
    }
    this.unbacked = seen;
  }

  /** The quit's last try, while the record can still be written. */
  flush(): void {
    for (const taskId of [...this.waiting.keys()]) this.retry(taskId);
    this.waiting.clear();
  }

  /** The record says a crewmate works here, and nothing is there or on its way. */
  private leftRunning(record: TaskRecord): boolean {
    return (
      record.status === "active" &&
      !record.deviceId &&
      (record.activity === "running" || record.activity === "starting") &&
      !this.core.tasks.has(record.id) &&
      !this.waits(record.id) &&
      !this.core.starts.underWay(record.id) &&
      !this.core.sessions.opening(record.id)
    );
  }

  /** Ends a record left running with no crewmate, so a stop, a cancel or a message finds it at rest. */
  endLeft(taskId: string): void {
    const record = this.core.options.tasks.get(taskId);
    if (!record || !this.leftRunning(record)) return;
    const { starts } = this.core.options.tasks;
    const returned = starts.beganNothing(taskId);
    const ended = this.attempt(taskId, "its end", () =>
      returned ? starts.returnUnbegun(taskId) : this.interrupt(taskId),
    );
    if (ended) this.tell(record, undefined, returned);
    this.core.facts.broadcastCrewCounts();
  }

  /**
   * A turn whose own run failed before its model answered, or whose end can
   * never be saved: nothing is left that would end it, so it ends here as
   * interrupted, its rows back on the lane for the next turn.
   */
  turnLost(task: TaskRuntime, caught: unknown): void {
    if (this.core.disposed() || this.core.tasks.get(task.id) !== task) return;
    console.error(`[crew] ${task.id}: a turn ended without its record:`, caught);
    if (task.turn.closing) {
      this.core.sessions.finish(task, "cancelled");
      return;
    }
    const spend = !refusedWrite(caught);
    const record = this.core.options.tasks.get(task.id);
    const end = () => {
      const rows = task.turn.takeRows();
      // A failure that is no refusal can meet the same rows again: they spend an attempt each time.
      if (spend) this.core.options.inbox.release(rows);
      this.interrupt(task.id);
      task.turn.rest();
      return () => {
        this.core.sessions.releaseLost(task);
        this.core.settling.locks.turnEnded(task.id);
        if (record) this.tell(record, caught, false);
        this.core.facts.broadcastCrewCounts();
      };
    };
    this.saveEnd(task, end, true);
  }

  /** The record of a turn that never ended by itself, in one commit: at rest, stalled, its rows back on the lane. */
  private interrupt(taskId: string): void {
    const { tasks, inbox } = this.core.options;
    const now = this.core.now();
    tasks.together(() => {
      inbox.reparkUndelivered(inbox.inFlight(taskId).map((row) => row.id));
      tasks.turns.setActivity(taskId, "interrupted");
      tasks.turns.markIdle(taskId, { at: now });
      // The wake that follows (`tell`) is the idle ladder's own second rung, so the task reads as stalled from
      // now on and the ladder asks again if nothing moves it.
      tasks.turns.recordRecovery(taskId, { rung: 2, count: 1, at: now });
    });
  }

  private tell(record: TaskRecord, caught: unknown, returned: boolean): void {
    this.attempt(record.id, "the first mate's word of it", () => {
      this.core.hooks().notifyOp(
        {
          facts: {
            kind: "record-refused",
            task: { id: record.id, title: record.title },
            ...(caught === undefined
              ? {}
              : { error: capWithOverflow(wordsOf(caught), "turn-error") }),
            ...(returned ? { returned: true as const } : {}),
          },
        },
        "agent",
        record.id,
      );
    });
  }
}

/**
 * The turn as it stands, to put back when the commit that ends it is refused.
 * Everything between runs in one synchronous step, so nothing else changed it.
 */
export function keepTurn(task: TaskRuntime): () => void {
  const kept = { ...task };
  const turn = task.turn.keep();
  return () => {
    for (const key of Object.keys(task) as (keyof TaskRuntime)[])
      if (!(key in kept)) delete (task as Partial<TaskRuntime>)[key];
    Object.assign(task, kept);
    turn();
  };
}
