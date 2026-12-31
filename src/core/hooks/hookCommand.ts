import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { HOOK_FILE_MAX_BYTES, type HookArg, type HookFile, type HookPart } from "@shared/hooks";
import { hostPlatform } from "../platform";

/**
 * The files a hook's command line names, and the line with each replaced by
 * a placeholder for its kept copy (docs/hooks.md, "Kept copies"): only a
 * copy of what the person approved runs, never the file as it is later.
 *
 * A file counts when a word of the line, quotes taken off, resolves to a
 * regular file under the home folder or the project's folder: an absolute
 * path, one under `~`, `$HOME` or `$CLAUDE_PROJECT_DIR` (in Claude Code's
 * documented form `"$CLAUDE_PROJECT_DIR"/.claude/hooks/x.sh` too), or a
 * relative path, which Claude Code runs from the project's folder. A word
 * that names a file from the project's folder and is not kept so marks the
 * hook `unkept`, since it would run what the crewmate's working copy holds:
 * one under `$CLAUDE_PROJECT_DIR`, `./` or `../` anywhere in the line, or a
 * relative path where the line names a program to run or the script a shell
 * or interpreter runs (`.claude/hooks/guard.sh`, `bash scripts/check.sh`),
 * in a user hook or missing from the project's folder. Other relative
 * arguments, such as `eslint src/`, are what a program reads, which is not
 * pinned. Nor is what code given inline names (`bash -c '...'`): that code
 * stays as written, and a shell's that starts with a file from the project's
 * folder marks the hook `unkept`.
 */

export type HookPlaces = {
  home: string;
  /** The project's own folder, for a project's hook; never a task's working copy. */
  project?: string;
};

/** A run of characters a shell reads as one word's text, quotes and expansions of the two folders included. */
const WORD = /(?:"[^"\n]*"|'[^'\n]*'|[^\s;&|<>()`'"])+/g;

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A word's text with its quotes taken off. */
function unquoted(word: string): string {
  let text = "";
  for (const piece of word.match(/"[^"]*"|'[^']*'|[^'"]+/g) ?? []) {
    if (piece.startsWith("'")) text += piece.slice(1, -1);
    else text += piece.startsWith('"') ? piece.slice(1, -1) : piece;
  }
  return text;
}

/**
 * A text that starts with the project's folder, by its variable or from
 * where a hook runs. Windows parts folders at either slash; elsewhere `\`
 * is a character of a name, as in the pattern `.\w+$`.
 */
const namesProject = (text: string) =>
  /^(?:\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b|\.\.?\/)/.test(text) ||
  (hostPlatform() === "win32" && /^\.\.?\\/.test(text));

/**
 * A word that names a file from the project's folder, which a crewmate's
 * hook would read from its working copy, where the crewmate writes, unless
 * a kept copy runs in its place.
 */
function fromProject({ word, runs, code }: LineWord): boolean {
  const text = unquoted(word);
  if (code) return code === "shell" && codeFromProject(text);
  if (namesProject(text)) return true;
  return runs && text.includes("/") && !isAbsolute(text) && !/^(?:~|\$)/.test(text);
}

/** The shells that take an option's name only from the next word; zsh takes `-oerrexit` too. */
const PLAIN_SHELLS = ["sh", "bash", "dash"];
const SHELLS = [...PLAIN_SHELLS, "zsh"];

/**
 * bash's long options that hold an o or a c. It takes each with one dash too,
 * where those letters are not its `-o` and `-c`.
 */
const NOT_BASH_LONG =
  "(?!-(?:login|noediting|noprofile|norc|posix|protected|rcfile|restricted|verbose|version|wordexp)$)";

/** Each program's short options that take no value, which may stand before one that does, as in `-ne`. */
const FLAGS = {
  python: "-[bBdEiIOPqRsStuvx]*",
  ruby: "-[acdlnpsSUvwWy0-9]*",
  perl: "-[acdfglnpsStTuUvwWX0-9]*",
};

/**
 * Programs whose first argument that is not an option is the script they
 * run, each with its options that give it code inline or a module instead:
 * in the same word, which the group holds, or else in the next. An option
 * with a value attached, such as `ruby -rset`, holds no other option's letter.
 */
const RUNS_SCRIPT = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^${NOT_BASH_LONG}-[A-Za-z]*c[A-Za-z]*$`),
  ]),
  ["zsh", /^-[A-Za-np-z]*c[A-Za-z]*$/],
  ["node", /^(?:-e|-p|-pe|--print|--eval(?:=(.*))?)$/s],
  ["bun", /^(?:-[ep]|--(?:eval|print)(?:=|$))(.*)$/s],
  ["python", new RegExp(`^${FLAGS.python}[cm](.*)$`, "s")],
  ["python3", new RegExp(`^${FLAGS.python}[cm](.*)$`, "s")],
  ["ruby", new RegExp(`^${FLAGS.ruby}e(.*)$`, "s")],
  ["perl", new RegExp(`^${FLAGS.perl}[eE](.*)$`, "s")],
]);

/** A program's entry in `RUNS_SCRIPT`: looked up by its file name, a Windows path's and `.exe` included. */
const programName = (program: string) => win32.basename(program).replace(/\.exe$/i, "");

/** Code a program is given inline: a shell's is a command line of its own, another program's is not. */
type InlineCode = "shell" | "other";

type LineWord = {
  word: string;
  index: number;
  /** A program, or the script a shell or interpreter runs. */
  runs: boolean;
  program: boolean;
  code?: InlineCode | undefined;
};

/** Matches one of these options alone. */
const oneOf = (options: string) => new RegExp(`^(?:${options.trim().split(/\s+/).join("|")})$`);

const PYTHON_VALUE = new RegExp(`^(?:${FLAGS.python}[WX]|--check-hash-based-pycs)$`);

/**
 * The options of `RUNS_SCRIPT`'s programs whose value is the next argument,
 * so that value is not the script, as each program's own help and a run of
 * it say. One missing here makes its value read as the script: the hook is
 * then listed as Not run, unless that value is a full path or a kept file,
 * when the script after it goes unchecked. bun's `--config` is not one: its
 * value counts only after `=`.
 */
const OPTION_VALUE = new Map<string, RegExp>([
  ...PLAIN_SHELLS.map((shell): [string, RegExp] => [
    shell,
    new RegExp(`^(?:${NOT_BASH_LONG}[-+][A-Za-z]*[oO][A-Za-z]*|--?rcfile|--?init-file)$`),
  ]),
  ["zsh", /^(?:[-+][A-Za-np-z]*o|--emulate)$/],
  [
    "node",
    // i18n-exempt: node's own options, never shown
    oneOf(`
      -r -C --(?:experimental-)?loader --allow-fs-(?:read|write) --build-snapshot-config
      --conditions --(?:cpu|heap)-prof-(?:dir|interval|name) --debug-port --diagnostic-dir
      --disable-(?:proto|warning) --dns-result-order --env-file(?:-if-exists)?
      --experimental-(?:config-file|sea-config|test-isolation) --heapsnapshot-near-heap-limit
      --(?:heapsnapshot|report|watch-kill)-signal --icu-data-dir --import --input-type
      --inspect-(?:port|publish-uid) --localstorage-file --max-http-header-size
      --max-old-space-size-percentage --network-family-autoselection-attempt-timeout
      --openssl-config --redirect-warnings --report-(?:dir|directory|filename) --require --run
      --secure-heap(?:-min)? --snapshot-blob --test-(?:concurrency|global-setup|isolation)
      --test-coverage-(?:branches|exclude|functions|include|lines) --test-(?:name|skip)-pattern
      --test-reporter(?:-destination)? --test-(?:rerun-failures|shard|timeout) --title
      --tls-(?:cipher-list|keylog) --trace-event-(?:categories|file-pattern)
      --trace-require-module --unhandled-rejections --use-largepages --v8-pool-size --watch-path
    `),
  ],
  [
    "bun",
    // i18n-exempt: bun's own options, never shown
    oneOf(`
      -r -d -l -F --preload --require --import --conditions --console-depth --cron-(?:period|title)
      --(?:cpu|heap)-prof-(?:dir|interval|name) --cwd --define --dns-result-order --drop
      --elide-lines --env-file --extension-order --feature --fetch-preconnect --filter --install
      --jsx-(?:factory|fragment|import-source|runtime) --loader --main-fields
      --max-http-header-size --port --shell --title --tsconfig-override --unhandled-rejections
      --user-agent
    `),
  ],
  ["python", PYTHON_VALUE],
  ["python3", PYTHON_VALUE],
  [
    "ruby",
    new RegExp(
      `^(?:${FLAGS.ruby}[rICEX]|--(?:(?:external-|internal-)?encoding|enable|disable|dump))$`,
    ),
  ],
  ["perl", new RegExp(`^${FLAGS.perl}I$`)],
]);

/**
 * Reads the arguments of the program `name` in their order: the script it
 * runs, the code it is given inline, or neither. Only a shell takes more
 * options between `-c` and its code; `node -p` before another option runs a
 * script, and every other program takes the next word as its code even when
 * that starts with a dash.
 */
function argumentReader(name: string): (text: string) => "script" | InlineCode | undefined {
  const inline = RUNS_SCRIPT.get(name);
  const shell = SHELLS.includes(name);
  let next: "script" | InlineCode | undefined = inline && "script";
  let value = false;
  return (text) => {
    if (value || !next) {
      value = false;
      return undefined;
    }
    const option =
      text.startsWith("-") ||
      (shell && /^\+[A-Za-z]/.test(text)) ||
      (name === "bun" && text === "run");
    if (option && (next !== "other" || name === "node")) {
      const code = inline?.exec(text);
      if (code) next = code[1] ? undefined : shell ? "shell" : "other";
      else if (next === "other") next = "script";
      value = OPTION_VALUE.get(name)?.test(text) ?? false;
      return undefined;
    }
    const role = next;
    next = undefined;
    return role;
  };
}

/** A word that sets a variable, as `LOG=/tmp/guard.log` does before a command. */
const SETS_VARIABLE = /^[A-Za-z_]\w*\+?=/;

/**
 * Each word of a command line with whether the line runs it: a program, at
 * the line's start and after each `;`, `&`, `|`, `(` or line break, never
 * after a redirection such as `&>` or `2>&1`, or the script a shell or
 * interpreter it names runs. Code given inline, as `bash -c` or `node -e`
 * takes it, is the command's own text, kept whole. In a shell's own code
 * (`within`) the words that set a variable are passed over, so the program
 * is the first word after them.
 */
function* lineWords(command: string, within = false): Generator<LineWord> {
  let end = 0;
  let sets = false;
  let read = argumentReader("");
  for (const match of command.matchAll(WORD)) {
    const word = match[0];
    const text = unquoted(word);
    const index = match.index ?? 0;
    const gap = command.slice(end, index).replace(/&>>?|>>?&|<&/g, "");
    const starts: boolean = sets || (end === 0 ? /^\s*$/.test(gap) : /[;&|(\n]/.test(gap));
    sets = within && starts && SETS_VARIABLE.test(word);
    const program = starts && !sets;
    if (starts) read = argumentReader(program ? programName(text) : "");
    const role = starts ? undefined : read(text);
    const code = role === "script" ? undefined : role;
    end = index + word.length;
    yield { word, index, runs: program || role === "script", program, code };
  }
}

/**
 * Whether a shell's inline code starts by running a file from the project's
 * folder. Only its first command is read, since a `cd` may have moved where
 * a later one looks.
 */
function codeFromProject(code: string): boolean {
  let programs = 0;
  for (const each of lineWords(code, true)) {
    if (each.program) programs += 1;
    if (programs > 1) return false;
    if ((each.runs || each.code) && fromProject(each)) return true;
  }
  return false;
}

/** A word's text with its quotes taken off and the two folders' names expanded; undefined when it expands anything else. */
function wordPath(word: string, places: HookPlaces): string | undefined {
  const text = unquoted(word);
  const project = places.project;
  const expanded = text
    .replace(/^~(?=\/|$)/, places.home)
    .replace(/\$\{HOME\}|\$HOME\b/g, places.home)
    .replace(/\$\{CLAUDE_PROJECT_DIR\}|\$CLAUDE_PROJECT_DIR\b/g, project ?? "\u0000");
  if (expanded.includes("\u0000") || expanded.includes("$")) return undefined;
  if (!expanded.includes("/") && !expanded.includes(sep)) return undefined;
  if (expanded.startsWith("-")) return undefined;
  return isAbsolute(expanded)
    ? resolve(expanded)
    : project
      ? resolve(project, expanded)
      : undefined;
}

const under = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}${sep}`);

function readFile(path: string): { data: Buffer; exec: boolean } | "large" | undefined {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return undefined;
    if (stat.size > HOOK_FILE_MAX_BYTES) return "large";
    return { data: readFileSync(path), exec: (stat.mode & 0o111) !== 0 };
  } catch {
    return undefined;
  }
}

type ReadFile = HookFile & { data: Buffer };

/** What a hook's command names, each file read now. */
type NamedFiles = {
  files: ReadFile[];
  large: boolean;
  /** A word names a file from the project's folder that has no kept copy, so it would run from the working copy. */
  unkept: boolean;
};

/**
 * Where the regular file at `path` sits in `files`, read into it once;
 * `large` for one too large to keep, and undefined when there is none under
 * the home folder or the project's folder.
 */
function fileAt(
  path: string | undefined,
  files: ReadFile[],
  places: HookPlaces,
): number | "large" | undefined {
  const inside =
    path !== undefined &&
    (under(path, places.home) || (places.project !== undefined && under(path, places.project)));
  const read = inside ? readFile(path) : undefined;
  if (path === undefined || !read) return undefined;
  if (read === "large") return "large";
  const index = files.findIndex((file) => file.path === path);
  if (index >= 0) return index;
  files.push({
    path,
    sha256: sha256(read.data),
    size: read.data.length,
    exec: read.exec,
    data: read.data,
  });
  return files.length - 1;
}

/** The files a command names and its parts, each file read now. */
export function hookCommandFiles(
  command: string,
  places: HookPlaces,
): NamedFiles & { parts: HookPart[] } {
  const files: ReadFile[] = [];
  const parts: HookPart[] = [];
  let large = false;
  let unkept = false;
  let at = 0;
  for (const each of lineWords(command)) {
    const { word, index: start } = each;
    const index = each.code ? undefined : fileAt(wordPath(word, places), files, places);
    if (index === "large") large = true;
    if (index === undefined || index === "large") {
      if (fromProject(each)) unkept = true;
      continue;
    }
    if (start > at) parts.push(command.slice(at, start));
    parts.push({ file: index });
    at = start + word.length;
  }
  if (at < command.length) parts.push(command.slice(at));
  return { files, parts, large, unkept };
}

/**
 * `text` with `${CLAUDE_PROJECT_DIR}` replaced by `folder`: the one thing
 * Claude Code replaces in an exec-form hook, where `$CLAUDE_PROJECT_DIR`,
 * `$HOME` and `~` reach the program as they are.
 */
export const withProject = (text: string, folder: string) =>
  text.replace(/\$\{CLAUDE_PROJECT_DIR\}/g, () => folder);

/**
 * The files Claude Code's exec form names, a program with its arguments
 * (docs/hooks.md, "A hook with args"), each with the place of its kept copy.
 * Nothing is a shell's here: each text is one word as it stands, quotes, `~`
 * and `$HOME` included. The program, by a path, and the script a shell or
 * interpreter runs, by any name, are what runs, so one that is neither kept
 * nor absolute marks the hook `unkept`: the working copy would decide it.
 * Code given inline is no path: it stays as written.
 */
export function hookArgsFiles(
  command: string,
  args: readonly string[],
  places: HookPlaces,
): NamedFiles & { parts: HookPart[]; args: HookArg[] } {
  const files: ReadFile[] = [];
  let large = false;
  let unkept = false;
  const keptAs = (text: string, runs: "program" | "script" | undefined): number | undefined => {
    // Windows reads `C:guard.exe` from the folder it runs in on that drive.
    const onDrive = hostPlatform() === "win32" && /^[A-Za-z]:/.test(text);
    const byPath = text.includes("/") || text.includes(sep) || onDrive;
    const placed = withProject(text, places.project ?? "\u0000");
    const names = !placed.includes("\u0000") && (runs === "script" || byPath);
    const path = !names
      ? undefined
      : isAbsolute(placed)
        ? resolve(placed)
        : places.project
          ? resolve(places.project, placed)
          : undefined;
    const index = fileAt(path, files, places);
    if (index === "large") large = true;
    else if (index !== undefined) return index;
    const working = runs === "script" || (runs === "program" && byPath);
    if ((working && !isAbsolute(text)) || namesProject(text)) unkept = true;
    return undefined;
  };
  const program = keptAs(command, "program");
  const read = argumentReader(programName(command));
  const kept = args.map((text): HookArg => {
    const role = read(text);
    if (role === "shell" && codeFromProject(text)) unkept = true;
    if (role === "shell" || role === "other") return { text };
    const file = keptAs(text, role);
    return { text, ...(file !== undefined ? { file } : {}) };
  });
  return {
    files,
    parts: [program !== undefined ? { file: program } : command],
    args: kept,
    large,
    unkept,
  };
}

/**
 * Why an organization's hook command cannot run as written, or undefined
 * when it can (docs/hooks.md, "An organization's hooks"): each program the
 * line runs, and each script a shell or interpreter it names runs, must be
 * an absolute path the administrator installed, and no word may name a
 * file from the project's folder, since the crewmate's working copy would
 * decide what runs.
 */
export function organizationCommandProblem(
  command: string,
): "not-absolute" | "working-copy" | undefined {
  const absolute = (word: string) => {
    const text = unquoted(word);
    return posix.isAbsolute(text) || /^(?:[A-Za-z]:[\\/]|\\\\)/.test(text);
  };
  let any = false;
  for (const each of lineWords(command)) {
    any = true;
    if (fromProject(each)) return "working-copy";
    if (each.runs && !absolute(each.word)) return "not-absolute";
  }
  return any ? undefined : "not-absolute";
}

/** A path as one shell word, in single quotes. */
export function shellWord(path: string, platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === "win32") return `"${path.replace(/"/g, '""')}"`;
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The command line that runs, each file part naming its kept copy (`copy`
 * gives a file index's path), or undefined when a copy is missing.
 */
export function runLine(
  parts: readonly HookPart[],
  copy: (index: number) => string | undefined,
  platform: NodeJS.Platform = hostPlatform(),
): string | undefined {
  let line = "";
  for (const part of parts) {
    if (typeof part === "string") {
      line += part;
      continue;
    }
    const path = copy(part.file);
    if (!path) return undefined;
    line += shellWord(path, platform);
  }
  return line;
}

/** Where a kept copy sits under a folder of copies: its fingerprint, then its own name. */
export function keptCopyPath(root: string, file: { sha256: string; name: string }): string {
  return join(root, file.sha256, file.name);
}
