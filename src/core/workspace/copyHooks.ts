import { join, resolve } from "node:path";
import type { CopyHooks } from "@shared/workCopies";
import { readdir, stat } from "../plainFs";
import { hostPlatformProfile } from "../platform";
import { configValues, git } from "./git";
import { GIT_HOOK_EVENTS } from "./gitHookEvents";

/**
 * Whether the project's Git hooks run in a working copy (#2875). Git says
 * nothing when the folder `core.hooksPath` names is missing: a commit just
 * passes. A clone on another computer has no such setting to find missing,
 * so a copy is also held against the hooks the project's own folder runs.
 */

/** Where Git looks for hooks in `dir`, the top of a checkout. */
async function hooksFolder(dir: string): Promise<{ path: string; named?: string; own: boolean }> {
  const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  // One scope and one value a time, the one Git obeys last. The app's own git turns hooks off on
  // its command line (`gitHooksOff.ts`), which a crewmate's git never sees.
  const words = await configValues(dir, ["--show-scope", "--type=path"], "core.hooksPath");
  let set: { scope: string; named: string } | undefined;
  for (let at = 0; at + 1 < words.length; at += 2) {
    const [scope = "", named = ""] = words.slice(at, at + 2);
    if (scope !== "command") set = { scope, named };
  }
  if (!set) return { path: join(common, "hooks"), own: true };
  return {
    path: resolve(dir, set.named),
    named: set.named,
    own: set.scope === "local" || set.scope === "worktree",
  };
}

async function readHooks(dir: string): Promise<CopyHooks & { own: boolean }> {
  const { path, named, own } = await hooksFolder(dir);
  const entries: string[] | null = await readdir(path).catch((caught: NodeJS.ErrnoException) => {
    if (caught.code === "ENOENT") return null;
    // Such as /dev/null, which turns hooks off on purpose.
    if (caught.code === "ENOTDIR") return [];
    throw caught;
  });
  if (!entries)
    return { names: [], own, ...(named !== undefined && own ? { missing: named } : {}) };
  const names: string[] = [];
  for (const event of GIT_HOOK_EVENTS) {
    if (!entries.includes(event)) continue;
    const file = await stat(join(path, event)).catch(() => null);
    // Git passes over a hook file it may not run, where the system has such a mark.
    if (file?.isFile() && (hostPlatformProfile().windows || (file.mode & 0o111) !== 0))
      names.push(event);
  }
  return { names, own };
}

/** The hooks that run in a working copy, or null where they cannot be read. */
export async function readCopyHooks(cwd: string): Promise<CopyHooks | null> {
  try {
    const { own: _own, ...hooks } = await readHooks(cwd);
    return hooks;
  } catch {
    return null;
  }
}

/** What of the project's Git hooks a working copy lacks. */
export type HooksGap = { missing?: string; names: string[] };

/**
 * The hooks the project's folder `projectDir` runs and the copy does not, or
 * the folder set for them that the copy lacks; null when it lacks none.
 * Hooks the person set for every repository are theirs, never the project's.
 */
export async function hooksGap(
  projectDir: string | undefined,
  copy: CopyHooks,
): Promise<HooksGap | null> {
  const project = projectDir ? await readHooks(projectDir).catch(() => null) : null;
  const names = project?.own ? project.names.filter((name) => !copy.names.includes(name)) : [];
  if (copy.missing === undefined && names.length === 0) return null;
  return { ...(copy.missing !== undefined ? { missing: copy.missing } : {}), names };
}
