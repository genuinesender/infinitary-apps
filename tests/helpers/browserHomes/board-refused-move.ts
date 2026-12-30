import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/**
 * One task in Backlog, the same one in Queued, or already started. The started one has a
 * working copy: boot gives a start that holds none back to Backlog.
 */
export default function seed(
  userDataDir: string,
  { title, lane }: { title: string; lane: "backlog" | "queued" | "working" },
): void {
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    if (lane === "working") {
      const worktreeDir = join(userDataDir, "crew", "moved");
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, { id: "moved", title, status: "idle", worktreeDir });
    } else {
      const startPolicy = lane === "queued" ? "when-ready" : "on-request";
      seedTask(tasks, { id: "moved", title, status: "queued", startPolicy });
    }
  } finally {
    db.close();
  }
}
