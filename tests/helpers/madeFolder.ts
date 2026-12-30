import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./scratchDirs";

/** A working copy's folder as `createTaskWorktree` leaves it: on disk, since a task whose folder is gone is refused. */
export function madeFolder(...parts: [string, ...string[]]): string {
  const dir = join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A folder of its own for a started task a test seeds and then messages, resumes or moves. */
export function seededWorkFolder(): string {
  return madeFolder(scratchDir("infinitary-seeded-work-"));
}
