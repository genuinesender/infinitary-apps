import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** A working copy's folder as `createTaskWorktree` leaves it: on disk, since a task whose folder is gone is refused. */
export function madeFolder(...parts: [string, ...string[]]): string {
  const dir = join(...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}
