import { access } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { preparedPublicationRemote } from "@shared/contributions";
import type { HomeMoveManifestHead } from "@shared/homeMove";
import { said, saidLine, saidPart, saidPartSchema } from "@shared/i18n/said";
import { UNPUSHED_LIMIT } from "@shared/workCopies";
import { z } from "zod";
import { pathRulesOf } from "../folderMove/pathRules";
import { appPathsFor } from "../paths";
import { openDatabase } from "../storage/db";
import { InboxStore } from "../storage/inboxStore";
import type { TaskRecord } from "../storage/taskRecords";
import { TaskWriter } from "../tasks/taskWriter";
import { isAncestor, resolveCommit } from "../workspace/changeReading";
import { NO_PROMPT } from "../workspace/clone";
import { copyKeeper } from "../workspace/copyKeeper";
import { git, REMOTE_TIMEOUT_MS } from "../workspace/git";
import { pushedTipOf } from "../workspace/taskBranches";

/**
 * The work a takeover brings back (docs/devices.md, "What the takeover
 * brings back"): the record crossed in the copy, and no working copy did, so
 * each task the old home itself ran gets its pushed branch and its folder
 * again from where its project lives. What was never pushed is only on the
 * old home, and is named on the task and in the takeover's answer.
 */

const REF = "refs/infinitary/brought-back/";
/** Read by git as `git clone` is: a large project's branch may take as long. */
const FETCH_TIMEOUT_MS = 30 * 60_000;

/** What stayed on the old home: each task by name, with why, and the projects that start empty here. */
export const workLeftSchema = z.object({
  /** The old home, as it is named. */
  computer: z.string(),
  tasks: z.array(z.object({ task: z.string(), why: z.array(saidPartSchema).min(1) })),
  projects: z.array(z.string()),
});
export type WorkLeft = z.infer<typeof workLeftSchema>;

export type BringBackInput = {
  /** The data folder the record was just placed in. */
  homeData: string;
  move: string;
  manifest: HomeMoveManifestHead;
  /** Each project's folder here and what cloning it came to. */
  projects: readonly { path: string; name: string; cloned: boolean; remotes: Remotes }[];
  /** Hears each folder before it is made, so an undo removes it. */
  made: (dir: string) => void;
  copying: (pid: number) => void;
  log: (line: string) => void;
};

type Remotes = HomeMoveManifestHead["projects"][number]["remotes"];
type Back = { head: string; dir: string };

export async function bringBackStartedWork(input: BringBackInput): Promise<WorkLeft> {
  const { homeData, manifest, log } = input;
  const left: WorkLeft = {
    computer: manifest.name,
    tasks: [],
    projects: input.projects
      .filter((project) => !project.cloned && project.remotes.length)
      .map((project) => project.name),
  };
  const db = openDatabase(homeData);
  try {
    const writer = new TaskWriter({ db });
    const inbox = new InboxStore(db);
    const contained = new Set<string>();
    const paths = appPathsFor(homeData);
    const workspace = copyKeeper(
      {
        worktreesDir: paths.worktreesDir,
        worktreeTrashDir: paths.worktreeTrashDir,
        worktreePoolDir: paths.worktreePoolDir,
        defaultWorkspaceDir: paths.defaultWorkspaceDir,
      },
      {
        knownHosts: () => [],
        pool: false,
        fetchTimeoutMs: REMOTE_TIMEOUT_MS,
        ownClone: (id) => contained.has(id),
      },
    );
    const heads = headsAt(log);
    for (const id of writer.store.liveOrClosedSinceIds(Number.POSITIVE_INFINITY)) {
      const record = writer.store.get(id);
      if (!record || !startedOnOldHome(record)) continue;
      const project = input.projects.find((each) => each.path === record.repoDir);
      let back: Back | undefined;
      let why = saidPart("recordTakeoverWhyNotFound");
      if (project && !project.cloned && project.remotes.length)
        why = saidPart("recordTakeoverWhyNotCloned", { project: project.name });
      else if (project?.cloned)
        try {
          const head = await pushedHead(record, project, heads.of, input.copying);
          if (head) {
            const dir = await freeDir(homeData, record);
            input.made(dir);
            if (record.runsIn) contained.add(id);
            await workspace.createTaskWorktree(
              id,
              project.path,
              { headSha: head, copy: dir },
              preparedPublicationRemote(record),
              { moving: record.branch },
            );
            back = { head, dir };
          } else if (heads.unread(project.path)) why = saidPart("recordTakeoverWhyNotRead");
        } catch (caught) {
          // i18n-exempt: a line of the work log, never shown
          log(`could not bring back the working copy of ${id}: ${String(caught)}`);
          why = saidPart("recordTakeoverWhyFailed");
        } finally {
          await git(project.path, ["update-ref", "-d", `${REF}${id}`]).catch(() => "");
        }
      const folder = folderThere(record, homeData, manifest);
      const missing = back
        ? await missingFrom(back.dir, back.head, record)
        : (record.delivery?.unpushed?.commits.length ?? 0);
      const commits = commitsPart(missing);
      const at = writer.now();
      const line = !back
        ? missing
          ? said("recordTakeoverLeftCommits", { why, commits, computer: manifest.name, folder })
          : said("recordTakeoverLeft", { why, computer: manifest.name, folder })
        : missing
          ? said("recordTakeoverPartly", {
              commits,
              computer: manifest.name,
              folder,
              head: back.head.slice(0, 7),
            })
          : said("recordTakeoverBack", { computer: manifest.name, head: back.head.slice(0, 7) });
      writer.write(() => {
        if (back)
          writer.patch(id, { worktreeDir: back.dir, workspaceState: "present", updatedAt: at });
        const words = saidLine(line);
        writer.addEvent({
          taskId: id,
          at,
          actor: "host",
          kind: "note",
          text: words.text,
          data: { news: !back || missing > 0, said: words.said },
          feed: !back || missing > 0,
        });
      })();
      if (back)
        inbox.enqueueSteerOnce(id, {
          facts: {
            kind: "work-brought-back",
            computer: manifest.name,
            folder,
            head: back.head,
            missing,
          },
          once: `work-brought-back:${input.move}`,
        });
      if (!back || missing)
        left.tasks.push({
          task: `${record.key || record.id} "${record.title.slice(0, 80)}"`,
          why: [...(back ? [] : [why]), ...(missing ? [commits] : [])],
        });
    }
  } finally {
    db.close();
  }
  return left;
}

/** Whether the old home itself ran the task in a working copy of its own, which did not cross. */
function startedOnOldHome(record: TaskRecord): boolean {
  return (
    record.kind === "work" &&
    record.status === "active" &&
    !record.deviceId &&
    Boolean(record.branch && record.worktreeDir)
  );
}

/**
 * The commit the task's branch is at where it was pushed, brought into the
 * project here. A task pushes to its own remote's push address, or the
 * project's, so those are read before what the clone brought; a review's
 * branch is never pushed, and its copy starts at the version it reads.
 */
async function pushedHead(
  record: TaskRecord,
  project: BringBackInput["projects"][number],
  headsOf: (repo: string, url: string) => Promise<ReadonlyMap<string, string>>,
  copying: (pid: number) => void,
): Promise<string | undefined> {
  const { path, remotes } = project;
  const own = preparedPublicationRemote(record);
  const at = async (urls: readonly (string | undefined)[]) => {
    for (const url of new Set(urls)) {
      if (!url || url === remotes[0]?.url) continue;
      if (!(await headsOf(path, url)).has(record.branch)) continue;
      const ref = `${REF}${record.id}`;
      await git(
        path,
        ["fetch", "--no-auto-maintenance", "--", url, `+refs/heads/${record.branch}:${ref}`],
        { timeoutMs: FETCH_TIMEOUT_MS, env: NO_PROMPT, onStart: copying },
      );
      return git(path, ["rev-parse", `${ref}^{commit}`]);
    }
    return undefined;
  };
  const pushed =
    (await at([own?.pushOrigin, ...remotes.flatMap((remote) => remote.pushUrls ?? [])])) ??
    (await pushedTipOf(path, record.branch)) ??
    (await at([own?.origin, ...remotes.map((remote) => remote.url)]));
  if (pushed) return pushed;
  const reads = record.shape?.kind === "review" ? record.delivery?.headSha : undefined;
  return (reads && (await resolveCommit(path, reads))) || undefined;
}

/** Each address's branches, asked once a takeover; one that cannot be read holds none, and marks its project unread. */
function headsAt(log: (line: string) => void) {
  const read = new Map<string, Promise<ReadonlyMap<string, string>>>();
  const unread = new Set<string>();
  const of = (repo: string, url: string) => {
    const known = read.get(url);
    if (known) return known;
    const asked = git(repo, ["ls-remote", "--heads", "--", url], {
      timeoutMs: REMOTE_TIMEOUT_MS,
      env: NO_PROMPT,
    }).then(
      (out) =>
        new Map(
          out.split("\n").flatMap((line) => {
            const [sha, ref] = line.split("\t");
            return sha && ref ? [[ref.replace(/^refs\/heads\//, ""), sha] as const] : [];
          }),
        ),
      () => {
        // i18n-exempt: a line of the work log, never shown
        log("could not read the branches one of a project's remotes holds");
        unread.add(repo);
        return new Map<string, string>();
      },
    );
    read.set(url, asked);
    return asked;
  };
  return { of, unread: (repo: string) => unread.has(repo) };
}

/** The commits last read as unpushed there that `head` does not hold here. */
async function missingFrom(dir: string, head: string, record: TaskRecord): Promise<number> {
  let missing = 0;
  if (record.shape?.kind === "review") return 0;
  for (const commit of record.delivery?.unpushed?.commits ?? [])
    if (!(await resolveCommit(dir, commit)) || !(await isAncestor(dir, commit, head))) missing += 1;
  return missing;
}

const isThere = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The task's own folder path, or one beside it: a folder an earlier stay left here is never written over. */
async function freeDir(homeData: string, record: TaskRecord): Promise<string> {
  const inside = relative(homeData, record.worktreeDir);
  const own =
    inside.startsWith("..") || isAbsolute(inside)
      ? join(appPathsFor(homeData).worktreesDir, record.id)
      : record.worktreeDir;
  let dir = own;
  for (let n = 2; await isThere(dir); n++) dir = `${own}-${n}`;
  return dir;
}

/** The task's folder as the old home names it. */
function folderThere(record: TaskRecord, homeData: string, manifest: HomeMoveManifestHead): string {
  if (!record.worktreeDir.startsWith(`${homeData}${sep}`)) return record.worktreeDir;
  const rules = pathRulesOf(manifest.from.userData);
  return [manifest.from.userData, ...record.worktreeDir.slice(homeData.length + 1).split(sep)].join(
    rules.sep,
  );
}

function commitsPart(count: number) {
  return count >= UNPUSHED_LIMIT
    ? saidPart("recordTakeoverCommitsMore", { count })
    : saidPart("recordTakeoverCommits", { count });
}
