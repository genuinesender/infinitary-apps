import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { cp, mkdir, pathExists, rename, rm } from "../plainFs";
import { unused } from "./handOverJournal";
import { MADE_SINCE_DIR, MOVED_AWAY_DIR } from "./record";

/** Where a project folder goes aside when it did not land in the data folder. */
const PROJECTS_DIR = "projects";

/** Moves `from`, whole, to `to`, a path not there yet; across disks it goes only once it is copied whole. */
async function moveWhole(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  try {
    await rename(from, to);
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code !== "EXDEV") throw caught;
    const partial = `${to}.partial`;
    await rm(partial, { recursive: true, force: true });
    await cp(from, partial, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    await rename(partial, to);
    await rm(from, { recursive: true, force: true });
  }
}

/** Moves what stands at `from` under `made-since`, at `at` or the next name free there. */
async function setAside(homeData: string, move: string, from: string, at: string): Promise<void> {
  if (!(await pathExists(from))) return;
  await moveWhole(from, unused(join(homeData, MOVED_AWAY_DIR, move, MADE_SINCE_DIR, at)));
}

/**
 * Sets a project folder the move made here aside with the record its first
 * mate wrote in: at its place under the data folder, else beside the others.
 */
export function setProjectAside(homeData: string, move: string, project: string): Promise<void> {
  const inside = relative(homeData, project);
  const at =
    inside && !inside.startsWith("..") && !isAbsolute(inside)
      ? inside
      : join(PROJECTS_DIR, basename(project));
  return setAside(homeData, move, project, at);
}

/** Sets a file the move placed outside the data folder aside, at its place in the record. */
export function setFileAside(
  homeData: string,
  move: string,
  path: string,
  landing: string,
): Promise<void> {
  return setAside(homeData, move, landing, join(...path.split("/")));
}
