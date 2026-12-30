import type { TaskBoard } from "@shared/tasks";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { presentBoard } from "../../src/shared/taskWaiting";
import { mountBoard, readBoard, unmountBoard } from "./boardCard";
import { shown } from "./devicesTab";
import { seededHome } from "./freshHome";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// `mountBoard` lays the page out from the same file.
vi.mock("../../src/panels/now/board.css", () => ({ default: "" }));

/**
 * "A refused press returns with the home's words" (primitives/predicted-changes.md, "Failure and
 * recovery"): the refusal of a move can land just before the reading that shows the task already
 * started elsewhere, and the tile's own moves, back from the lane it was drawn in and on to
 * Working, then took the reason's place.
 */

const TITLE = "Haul the anchor";

afterEach(unmountBoard);

const boardOf = async (lane: "backlog" | "queued" | "working") =>
  presentBoard((await seededHome({ title: TITLE, lane }))["inf:tasks:board"] as TaskBoard, []);
const line = () => document.querySelector("[data-board-live]")?.textContent;
const tile = () => document.querySelector('[data-board-tile="moved"]');

test("a refused move keeps its reason through every move the tile then makes", async () => {
  const waiting = await boardOf("backlog");
  const queued = await boardOf("queued");
  const started = await boardOf("working");
  const key = waiting.tasks.find((task) => task.title === TITLE)?.key;
  const why = `Cannot move ${key}: it has already started.`;
  mountBoard(waiting, { run: async () => ({ ok: false, text: why }) });
  await userEvent.click(await shown('[data-board-more="moved"] button'));
  await userEvent.click(await shown('[data-menu-item="queue"]'));
  await userEvent.click(await shown('[data-board-confirm-act="go"] button'));
  await expect.poll(line).toBe(why);
  await expect.poll(() => document.activeElement === tile()).toBe(true);
  for (const [board, lane, name] of [
    [queued, "queued", "Queued"],
    [started, "working", "Working"],
  ] as const) {
    readBoard(board);
    await expect.poll(() => tile()?.getAttribute("data-board-lane")).toBe(lane);
    await expect.poll(line).toBe(`${why} ${key} moved to ${name}.`);
    await expect.poll(() => document.activeElement === tile()).toBe(true);
  }
});
