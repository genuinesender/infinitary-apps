import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { HookPart, HookRun } from "@shared/hooks";
import { hostEnv, withTaskGitKey } from "../hostEnv";
import { processRoots } from "../placed/processRoots";
import { hostPlatform } from "../platform";
import { asTaskProgram } from "../taskPrograms";
import { endWindowsTree } from "../tasks/windowsTree";
import { keptCopyPath, runLine, withProject } from "./hookCommand";
import type { HookEnd } from "./hookWire";
import { missingWindowsProgram } from "./windowsProgram";

/**
 * Runs one approved hook (docs/hooks.md, "Where it runs"): its kept
 * copies' command line through the system shell, in the crewmate's working
 * copy, with Claude Code's input on standard input and
 * `CLAUDE_PROJECT_DIR` naming the working copy. A hook with `args`, Claude
 * Code's exec form, starts its one program with exactly those arguments and
 * no shell. It runs under its task's process root, so stopping the task ends
 * it, and past its time limit it is killed and counts as not finished. On
 * Windows a line whose program cmd.exe would not find counts as not started
 * without running (`missingWindowsProgram`).
 */

/** The most a hook may print that is read, per stream. */
const OUTPUT_MAX = 64 * 1024;

export type HookRunContext = {
  /** The folder of kept copies on this computer, or undefined when none is kept here. */
  copies: string | undefined;
  cwd: string;
  /** The task the crewmate works on, which owns the hook's process. */
  owner: string;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
};

/**
 * A hook's one program and its arguments, each kept file its copy's path and
 * Claude Code's placeholder for the project's folder the working copy, or
 * undefined when a copy is missing.
 */
function execForm(
  parts: readonly HookPart[],
  args: readonly HookPart[],
  copy: (index: number) => string | undefined,
  cwd: string,
): { file: string; args: string[] } | undefined {
  const words = [...parts, ...args].map((part) =>
    typeof part === "string" ? withProject(part, cwd) : copy(part.file),
  );
  const [file, ...rest] = words.filter((word) => word !== undefined);
  return file === undefined || rest.length + 1 < words.length ? undefined : { file, args: rest };
}

export async function runHook(
  hook: HookRun,
  input: Record<string, unknown>,
  context: HookRunContext,
): Promise<HookEnd> {
  if (hook.refuse !== undefined) return { ran: false, why: "start", detail: hook.refuse };
  const root = context.copies;
  const missing: string[] = [];
  const copy = (index: number) => {
    const file = hook.files[index];
    if (!file || !root) {
      missing.push(file?.name ?? String(index));
      return undefined;
    }
    const path = keptCopyPath(root, file);
    if (!existsSync(path)) {
      missing.push(file.name);
      return undefined;
    }
    return path;
  };
  const platform = context.platform ?? hostPlatform();
  const windows = platform === "win32";
  const run = hook.args
    ? execForm(hook.parts, hook.args, copy, context.cwd)
    : runLine(hook.parts, copy, platform);
  if (run === undefined) return { ran: false, why: "copy", detail: missing.join(", ") };
  // A hook runs for its task, so its git pushes as the task's shell would.
  const env = hostEnv({
    CLAUDE_PROJECT_DIR: context.cwd,
    ...withTaskGitKey(undefined, context.owner)?.env,
  });
  // cmd.exe answers a missing program with exit 1; a program started with no shell fails to start by itself.
  const absent =
    windows && typeof run === "string"
      ? await missingWindowsProgram(run, { cwd: context.cwd, env })
      : undefined;
  // i18n-exempt: served to the crewmate model as why its call stopped.
  if (absent !== undefined) return { ran: false, why: "start", detail: `${absent} was not found` };
  if (context.signal?.aborted)
    // i18n-exempt: served to the crewmate model as why its call stopped.
    return { ran: false, why: "start", detail: "the call was cancelled" };
  return new Promise<HookEnd>((done) => {
    let stdout = "";
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    try {
      const options = {
        cwd: context.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"] as ["pipe", "pipe", "pipe"],
        // Its own process group, so a hook ended early ends with every program it started.
        detached: !windows,
        windowsHide: true,
      };
      if (windows && typeof run === "string") child = spawn(run, { ...options, shell: true });
      else {
        // Elsewhere the system shell is `/bin/sh -c`, as Node's `shell: true` runs it.
        const [file, args, label] =
          typeof run === "string"
            ? ["/bin/sh", ["-c", run], run]
            : [run.file, run.args, [run.file, ...run.args].join(" ")];
        // Started first for Linux's out-of-memory killer (../taskPrograms.ts).
        const command = asTaskProgram(file, args, platform, { owner: context.owner, label });
        child = spawn(command.file, command.args, options);
      }
    } catch (caught) {
      done({
        ran: false,
        why: "start",
        detail: caught instanceof Error ? caught.message : String(caught),
      });
      return;
    }
    let settled = false;
    const finish = (end: HookEnd) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", onAbort);
      done(end);
    };
    const release = child.pid !== undefined ? processRoots.add(child.pid, context.owner) : () => {};
    const end = () => {
      try {
        if (child.pid !== undefined && !windows) process.kill(-child.pid, "SIGKILL");
        else if (child.pid !== undefined) endWindowsTree(child.pid, () => child.kill("SIGKILL"));
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "timeout", detail: `${hook.timeout} seconds` });
    }, hook.timeout * 1000);
    const onAbort = () => {
      end();
      // i18n-exempt: served to the crewmate model as why its call stopped.
      finish({ ran: false, why: "start", detail: "the call was cancelled" });
    };
    context.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < OUTPUT_MAX)
        stdout += chunk.toString("utf8").slice(0, OUTPUT_MAX - stdout.length);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < OUTPUT_MAX)
        stderr += chunk.toString("utf8").slice(0, OUTPUT_MAX - stderr.length);
    });
    child.on("error", (error) => {
      release();
      finish({ ran: false, why: "start", detail: error.message });
    });
    child.on("close", (code, signal) => {
      release();
      if (code === null)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: `it ended on ${signal ?? "a signal"}` });
      // sh answers 126 or 127 when the program cannot start or is not found, as
      // Git Bash does on Windows; cmd.exe answers 1, so its program was looked up first.
      else if (code === 126 || code === 127)
        // i18n-exempt: served to the crewmate model as why its call stopped.
        finish({ ran: false, why: "start", detail: stderr.trim() || `exit ${code}` });
      else finish({ ran: true, code, stdout, stderr });
    });
    // A hook that never reads its input closes the pipe early; that is no failure of the hook.
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}
