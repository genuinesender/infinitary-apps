import { join } from "node:path";
import { approvedHookSchema, type HookRow, type SavedHooks } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { crewOf, personHooks, turnOnAll } from "../../../tests/helpers/personHooks";
import { HooksRefused } from "./homeHooks";
import { afterCall, beforeCall } from "./hookStep";

/**
 * The ask (INF-23612): "a user or project hook in Claude Code's exec form
 * (command plus args) runs with its args exactly as written, or is listed as
 * Not run with that reason; it never runs its command alone", and the reader
 * "says what it does with a hook's shell and if fields". The bug: a guard
 * written as an interpreter with its script in `args` was turned on, the
 * interpreter ran alone and read the call as its program, and `rm -rf` went
 * on. What each field means is Claude Code's own hooks reference, "Exec form
 * and shell form".
 */

/** A guard as a person writes one: it reads Claude Code's input and refuses each text it is given. */
const GUARD = `import { readFileSync } from "node:fs";
const call = JSON.parse(readFileSync(0, "utf8"));
const denied = process.argv.slice(3).find((text) => (call.tool_input.command ?? "").includes(text));
if (denied) {
  console.error("no " + denied + " here");
  process.exit(2);
}
`;

const bash = (hooks: unknown[]) => ({ PreToolUse: [{ matcher: "Bash", hooks }] });
const RM = { command: "rm -rf build" };

/** What keeps a listed hook from running, as the row words it: the field when it names one. */
const reason = ({ hook }: HookRow) => hook.notRunField ?? hook.notRun;

describe("a person's hook with args", () => {
  it("starts its program with its args, so the guard stops the call it was written for", async () => {
    const person = personHooks();
    const guard = person.file(join(person.home, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeUser(
      bash([{ type: "command", command: "node", args: [guard, "--deny", "rm -rf"] }]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    const [row] = (await hooks.view()).rows;
    expect(row?.state).toBe("on");
    expect(row?.hook.command).toBe("node");
    expect(row?.hook.args).toEqual([
      { text: guard, file: 0 },
      { text: "--deny" },
      { text: "rm -rf" },
    ]);
    expect(row?.hook.files.map((file) => file.path)).toEqual([guard]);

    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(stopped.stop).toMatchObject({ answer: "deny" });
    expect(stopped.stop?.words).toContain("no rm -rf here");
    expect(stopped.stop?.hook).toContain(`node ${guard} --deny 'rm -rf'`);
    const went = await beforeCall(crewOf(hooks), "pi", person.work, "bash", { command: "ls" });
    expect(went.stop).toBeUndefined();

    // Its script is a kept copy: a source changed since shows Changed, and what was approved runs.
    person.file(guard, "process.exit(0);\n");
    expect((await hooks.view()).rows[0]?.state).toBe("changed");
    const kept = await beforeCall(crewOf(hooks), "pi", person.work, "bash", RM);
    expect(kept.stop?.words).toContain("no rm -rf here");
  });

  it("shows Changed when only an argument changed", async () => {
    const person = personHooks();
    const written = (deny: string) =>
      bash([{ type: "command", command: "node", args: ["/opt/guards/guard.mjs", "--deny", deny] }]);
    person.writeUser(written("rm -rf"));
    const hooks = person.open();
    await turnOnAll(hooks);
    person.writeUser(written("nothing"));
    const [row] = (await hooks.view()).rows;
    expect(row?.state).toBe("changed");
    expect(row?.approved?.args?.map((arg) => arg.text)).toEqual([
      "/opt/guards/guard.mjs",
      "--deny",
      "rm -rf",
    ]);
  });

  it("runs a project's script from its kept copy, named by Claude Code's placeholder", async () => {
    const person = personHooks();
    const guard = person.file(join(person.project.path, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeProject(
      bash([
        {
          type: "command",
          command: "node",
          args: ["${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs", "--deny", "rm -rf"],
        },
      ]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.hook.files.map((file) => file.path)).toEqual([guard]);
    // The working copy's own guard, which the crewmate can write, lets every call through.
    person.file(join(person.work, ".claude", "hooks", "guard.mjs"), "process.exit(0);\n");
    const crew = crewOf(hooks, person.project.id);
    const stopped = await beforeCall(crew, "claude", person.work, "Bash", RM);
    expect(stopped.stop?.words).toContain("no rm -rf here");
  });
});

describe("a person's hook that cannot run as written", () => {
  it("is listed as Not run with the field or file at fault, and turns on for no one", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        // Read from where the hook runs, the crewmate's working copy, which the crewmate writes.
        { type: "command", command: "python3", args: ["guard.py"] },
        { type: "command", command: "python3", args: ["-X", "utf8", "scripts/guard.py"] },
        { type: "command", command: "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.sh", args: [] },
        { type: "command", command: "./guard.sh", args: ["--strict"] },
        // No shell reads args, so this is a folder named ~ in the working copy.
        { type: "command", command: "python3", args: ["~/.claude/hooks/guard.py"] },
        { type: "command", command: "echo", args: ["x".repeat(8000), "y".repeat(8000)] },
        { type: "command", command: "exit 2", shell: "powershell" },
      ]),
    );
    person.writeProject(
      bash([
        { type: "command", command: "python3", args: "guard.py" },
        { type: "command", command: "python3", args: ["guard.py", 3] },
        { type: "command", command: "python3", args: null },
        { type: "command", command: "exit 2", shell: "zsh" },
        { type: "command", command: "python3", args: ["missing.py"] },
      ]),
    );
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    const { rows } = await hooks.view();
    expect(rows.map(reason)).toEqual([
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "working-copy-file",
      "long-command",
      "shell",
      "args",
      "args",
      "args",
      "shell",
      "working-copy-file",
    ]);
    // A view that does not know the field still reads each as Not run.
    expect(rows.every((row) => row.hook.notRun !== undefined)).toBe(true);
    for (const { hook } of rows)
      await expect(
        hooks.change({ kind: "on", id: hook.id, fingerprint: hook.fingerprint }),
      ).rejects.toBeInstanceOf(HooksRefused);
    expect(hooks.runsFor(person.project.id)).toEqual([]);
  });

  it("is not a hook whose args only look like an option's value, inline code or a file it reads", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        { type: "command", command: "python3", args: ["-X", "utf8", "/opt/guards/guard.py"] },
        { type: "command", command: "bash", args: ["-euo", "pipefail", "/opt/guards/guard.sh"] },
        { type: "command", command: "node", args: ["-e", "process.exit(0)"] },
        { type: "command", command: "npx", args: ["eslint", "src/"] },
        // Claude Code reads no shell beside args, and bash is its own default.
        { type: "command", command: "node", args: ["-e", "0"], shell: "powershell" },
        { type: "command", command: "exit 0", shell: "bash" },
      ]),
    );
    const hooks = person.open();
    await hooks.change({ kind: "enabled", enabled: true });
    expect((await hooks.view()).rows.map(reason)).toEqual(Array(6).fill(undefined));
  });
});

describe("a person's hook with an if rule", () => {
  it("runs on every call its matcher covers, keeps the rule for its row, and stays On when only the rule changes", async () => {
    const person = personHooks();
    const written = (rule: string) =>
      bash([{ type: "command", command: "echo held >&2; exit 2", if: rule }]);
    person.writeUser(written("Bash(git push *)"));
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.hook.if).toBe("Bash(git push *)");
    const stopped = await beforeCall(crewOf(hooks), "pi", person.work, "bash", { command: "ls" });
    expect(stopped.stop?.words).toContain("held");
    person.writeUser(written("Bash(git *)"));
    const [row] = (await hooks.view()).rows;
    expect([row?.state, row?.hook.if]).toEqual(["on", "Bash(git *)"]);
  });
});

/**
 * An approval as the app saved it before it read `args` or `shell`: the
 * command it showed, its fingerprint over the command alone and nothing of
 * the field.
 */
function olderApproval(
  person: ReturnType<typeof personHooks>,
  command: string,
  fingerprint = "0".repeat(64),
): SavedHooks {
  return {
    enabled: true,
    approved: [
      {
        id: "user-f16b2b75084e8c9553553b9c",
        source: "user",
        origin: person.userFile,
        event: "PreToolUse",
        matcher: "Bash",
        type: "command",
        command,
        timeout: 60,
        files: [],
        parts: [command],
        fingerprint,
        approvedAt: 1,
      },
    ],
    written: [],
  };
}

describe("a hook turned on before Infinitary read its args", () => {
  it.each([
    ["args", { type: "command", command: "node", args: ["/opt/guards/guard.mjs"] }],
    ["shell", { type: "command", command: "node", shell: "powershell" }],
  ])(
    "never runs its command alone: without its %s it stops each call until turned on again",
    async (field, hook) => {
      const person = personHooks();
      person.writeUser(bash([hook]));
      person.settings.setHooks(olderApproval(person, "node"));
      const hooks = person.open();
      const [row] = (await hooks.view()).rows;
      expect(row?.state).toBe("changed");
      expect(row?.approved?.fieldMissed).toBe(field);
      const stopped = await beforeCall(crewOf(hooks), "claude", person.work, "Bash", RM);
      expect(stopped.stop).toMatchObject({ answer: "deny" });
      expect(stopped.stop?.words).toContain(`without its ${field}`);
      // A later start still knows, and so does one whose source has lost the field since.
      person.writeUser(bash([{ type: "command", command: "node" }]));
      const again = person.open();
      expect((await again.view()).rows[0]?.state).toBe("changed");
      expect(again.runsFor(null)[0]?.refuse).toContain(`without its ${field}`);
    },
  );

  it("runs as written once it is turned on again", async () => {
    const person = personHooks();
    const guard = person.file(join(person.home, ".claude", "hooks", "guard.mjs"), GUARD);
    person.writeUser(
      bash([{ type: "command", command: "node", args: [guard, "--deny", "rm -rf"] }]),
    );
    person.settings.setHooks(olderApproval(person, "node"));
    const hooks = person.open();
    await turnOnAll(hooks);
    expect((await hooks.view()).rows[0]?.state).toBe("on");
    const crew = crewOf(hooks);
    expect((await beforeCall(crew, "pi", person.work, "bash", RM)).stop?.words).toContain(
      "no rm -rf here",
    );
    expect((await beforeCall(crew, "pi", person.work, "bash", { command: "ls" })).stop).toBe(
      undefined,
    );
  });

  // The fingerprint is the one the app wrote for this hook before it read args.
  it("leaves a hook with none On", async () => {
    const person = personHooks();
    const command = "python3 /opt/guards/guard.py";
    person.writeUser(bash([{ type: "command", command }]));
    person.settings.setHooks(
      olderApproval(
        person,
        command,
        "532a564e7cdb9816cb7ce28d567fca75de821f1760a6443dad74b903b3752e57",
      ),
    );
    const hooks = person.open();
    expect((await hooks.view()).rows[0]?.state).toBe("on");
    expect(hooks.runsFor(null)[0]?.refuse).toBeUndefined();
  });
});

describe("a saved hook with args", () => {
  // Going back to a build that reads no args would run the command alone.
  it("comes back whole, in a shape a build that reads no args leaves out", async () => {
    const person = personHooks();
    person.writeUser(
      bash([
        { type: "command", command: "node", args: ["/opt/guards/guard.mjs", ""] },
        { type: "command", command: "/opt/guards/guard.sh" },
      ]),
    );
    const hooks = person.open();
    await turnOnAll(hooks);
    expect(person.settings.getHooks().approved[0]?.args).toEqual([
      { text: "/opt/guards/guard.mjs" },
      { text: "" },
    ]);
    const olderBuild = approvedHookSchema.omit({ args: true, fieldMissed: true });
    expect(person.savedApprovals().map((entry) => olderBuild.safeParse(entry).success)).toEqual([
      false,
      true,
    ]);
  });
});

describe("an after-call hook with args", () => {
  it("fails the result it was written to fail", async () => {
    const person = personHooks();
    person.writeUser({
      PostToolUse: [
        {
          matcher: "Edit",
          hooks: [
            {
              type: "command",
              command: "sh",
              args: ["-c", 'echo "$1" >&2; exit 2', "sh", "3 errors"],
            },
          ],
        },
      ],
    });
    const hooks = person.open();
    await turnOnAll(hooks);
    const edit = { file_path: "a.ts", old_string: "a", new_string: "b" };
    const after = await afterCall(crewOf(hooks), "claude", person.work, "Edit", edit, {});
    expect(after.fail?.words).toContain("3 errors");
  });
});
