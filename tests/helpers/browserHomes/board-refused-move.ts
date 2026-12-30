import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";

/** One task in Backlog, or the same one already started. */
export default function seed(
  userDataDir: string,
  { title, started }: { title: string; started: boolean },
): void {
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), {
      id: "moved",
      title,
      ...(started
        ? { status: "running" as const }
        : { status: "queued" as const, startPolicy: "on-request" as const }),
    });
  } finally {
    db.close();
  }
}
