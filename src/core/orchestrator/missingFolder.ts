import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { englishOf, said } from "@shared/i18n/said";
import { isFolderRepair } from "@shared/routingPolicy";
import type { TaskRecord } from "../storage/taskRecords";

/** One look on the calling thread: the click or message that asks is answered at once (`scripts/main-thread-waits.ts`). */
const isThere = (path: string) => existsSync(path);

/**
 * Whether a started task's own folder should be on this computer and is
 * gone, as after a takeover that could not bring it back (docs/devices.md,
 * "What the takeover brings back"). Its conversation cannot open without it,
 * however often it is tried. A task on another computer keeps its folder
 * there, and one moving here has none until its move makes it.
 */
export function folderGone(
  record: Pick<TaskRecord, "kind" | "status" | "deviceId" | "worktreeDir" | "shape">,
): boolean {
  return (
    record.kind === "work" &&
    record.status === "active" &&
    !record.deviceId &&
    Boolean(record.worktreeDir) &&
    !record.shape?.computer_move &&
    !isFolderRepair(record.shape?.in_place) &&
    !isThere(record.worktreeDir)
  );
}

/** What a message or a Start on such a task is answered, in English where a tool reads it. */
export function folderGoneText(
  record: Pick<TaskRecord, "id" | "key" | "title">,
  audience: "tool" | "captain",
): string {
  const task = `${record.key || record.id} "${record.title}"`;
  return audience === "tool"
    ? englishOf(said("taskFolderGone", { task }))
    : m.taskFolderGone({ task });
}

/**
 * Whether a local merge would find neither the task's folder nor its branch
 * in the project here, read without git since the click that asks waits on
 * it. A project whose branches git keeps another way than files is left to
 * the merge itself, which refuses in the same words.
 */
export function branchGone(
  record: Pick<TaskRecord, "deviceId" | "worktreeDir" | "repoDir" | "branch">,
): boolean {
  const { branch, repoDir, worktreeDir } = record;
  if (record.deviceId || !branch || !repoDir) return false;
  const git = join(repoDir, ".git");
  const holds = [worktreeDir, join(git, "reftable"), join(git, "refs", "heads", branch)];
  if (holds.some((path) => path && isThere(path)) || !isThere(join(git, "HEAD"))) return false;
  try {
    return !readFileSync(join(git, "packed-refs"), "utf8")
      .split("\n")
      .some((line) => line.endsWith(` refs/heads/${branch}`));
  } catch (caught) {
    return (caught as NodeJS.ErrnoException).code === "ENOENT";
  }
}
