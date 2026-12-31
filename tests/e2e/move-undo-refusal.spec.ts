import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ArrivingHeldError } from "../../src/core/homeMove/arrivingHeld";
import { ARRIVING_FILE, type StartHold } from "../../src/core/homeMove/arrivingState";
import { HOME_ARRIVING_DIR } from "../../src/core/homeMove/record";
import { openDatabase } from "../../src/core/storage/db";
import { RUN_WORDS } from "../../src/main/runCommand";
import { scratchDir } from "../helpers/scratchDirs";
import { endCommands, run, runEnv } from "./commandRun";
import { MACBOOK } from "./homeMoveFixtures";
import { launchApp } from "./launch";
import { windowShot } from "./pictures";

// Outside issue #2774: Infinitary opened on the computer a move was being placed on, or taken back
// from, started a second first mate there and stopped the work service that had to finish, so what
// was written to it was lost. It starts none, and says what is going on and which file holds it up
// (docs/devices.md, "The app while a move is placed").
const MOVE = "6f1d2c3b-4a5e-4f60-8b7c-9d0e1f2a3b4c";

test.afterEach(() => endCommands());

test("the app opened while a move is placed or taken back starts no first mate and says why, in its window and its run", async () => {
  test.setTimeout(120_000);
  const home = scratchDir("inf-move-undo-");
  openDatabase(home).close();
  const placed = readFileSync(join(home, "firstmate.db"));
  const held = join(home, "projects", "notes & plans", "index");
  const move = join(home, "work", HOME_ARRIVING_DIR, MOVE);
  mkdirSync(move, { recursive: true });
  const arriving = { aside: true, homeNumber: 1, clones: [], guarded: true, starting: false };
  const holds: [StartHold, object][] = [
    [{ doing: "placing" }, arriving],
    [
      { doing: "undoing", held },
      { ...arriving, undoing: true, written: true, held },
    ],
  ];
  for (const [hold, state] of holds) {
    const mark = JSON.stringify(state);
    writeFileSync(join(move, ARRIVING_FILE), mark);
    const { refusal } = new ArrivingHeldError(hold);
    const app = await launchApp({ userDataDir: home, env: MACBOOK, shell: false });
    try {
      await expect(app.page.getByRole("heading", { name: refusal.title })).toBeVisible();
      await expect(app.page.getByRole("main")).toContainText(refusal.message);
      await expect(app.page.getByRole("main")).toContainText(refusal.next);
      expect(await app.page.evaluate(() => typeof window.infinitary)).toBe("undefined");
      await windowShot(app.page, test.info().outputPath(`${hold.doing}.png`));
    } finally {
      await app.close();
    }

    const ran = run(await runEnv(home));
    expect(await ran.exited, ran.error()).toBe(1);
    for (const line of RUN_WORDS.refusal(refusal)) expect(ran.error()).toContain(line);
    // The move is the work service's to settle: a start touches neither its mark nor what it placed.
    expect(readFileSync(join(move, ARRIVING_FILE), "utf8")).toBe(mark);
    expect(readFileSync(join(home, "firstmate.db"))).toEqual(placed);
  }
});
