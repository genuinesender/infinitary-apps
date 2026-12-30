import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/**
 * One task in Backlog, or the same one already started. The started one has a
 * working copy: boot gives a start that holds none back to Backlog.
 */
export default function seed(
  userDataDir: string,
  { title, started }: { title: string; started: boolean },
): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    if (started) {
      const worktreeDir = join(userDataDir, "crew", "moved");
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, { id: "moved", title, status: "idle", worktreeDir });
    } else {
      seedTask(tasks, { id: "moved", title, status: "queued", startPolicy: "on-request" });
    }
  } finally {
    db.close();
  }
}
