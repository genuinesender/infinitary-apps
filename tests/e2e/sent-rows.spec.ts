// @ts-nocheck
import { readFileSync } from "node:fs";
import { type Browser, chromium, expect, type Page, test } from "@playwright/test";
import { CARD_OVERLAY_ATTRIBUTE, CARD_OVERLAY_DEFAULT_KEY } from "@shared/cardOverlay";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { chromiumLaunchOptions } from "../helpers/browserChromiumTemp";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { pairTab } from "./pairedBrowser";
import { readSavedData } from "./savedData";
import { windowShot } from "./pictures";
import { resizeWindow } from "./layout";
import { showCard, shownCard, shownEntry } from "./stack";

let out = "";
const GO = "Take the east harbour";
const cards = ["Choose the harbour for Friday", "Choose the crew for Friday", "Choose the boat for Friday"].map((title, i) => ({
  id: `card-${i}`,
  title,
  body: "<p>The east harbour has room on Friday; the west one is full until noon.</p>",
  actions: [
    { id: "go", label: GO, default: true },
    { id: "wait", label: "Wait a week" },
  ],
}));
const seed = () => {
  const dir = scratchDir("infinitary-undo-overlay-");
  const db = openDatabase(dir);
  const store = new CardStore(db);
  cards.forEach((card, i) =>
    store.upsert({
      author: "firstmate",
      meta: "firstmate",
      priority: 20,
      status: "ready",
      createdAt: Date.now() + i,
      ...card,
    } as never),
  );
  db.close();
  return dir;
};
const recorded = (dir: string) =>
  readSavedData(dir, (db) =>
    (
      db.prepare("SELECT id FROM cards WHERE resolved_at IS NOT NULL ORDER BY id").all() as {
        id: string;
      }[]
    ).map((r) => r.id),
  );
const picture = (name: string) => {
  const text = readFileSync(`${out}/${name}.png`).toString("base64");
  const parts = text.match(/.{1,4000}/g) ?? [];
  parts.forEach((part, i) => console.log(`SHOT ${name} ${i + 1}/${parts.length} ${part}`));
};
const say = (line: string) => console.log(`PROOF ${line}`);
import { setThemeViaSettings } from "./theme";
const STATE: string = "before";
for (const theme of ["dark", "light"] as const) {
test(`overlay ${theme}`, async () => {
  test.setTimeout(120_000);
  out = scratchDir("infinitary-undo-pictures-");
  const dir = seed();
  const launched = await launchApp({ userDataDir: dir, withMockProvider: true });
  const { app, page } = launched;
  try {
    await setThemeViaSettings(page, theme, { close: true });
    // The system-wide key is stood in: nothing is registered with the Mac, and the panel never shows on its screen or takes its keys.
    await app.evaluate(({ app: electron, globalShortcut }) => {
      const held = new Map<string, () => void>();
      (globalThis as any).__keys = held;
      globalShortcut.register = ((key: string, run: () => void) => (
        held.set(key, run), true
      )) as never;
      globalShortcut.unregister = ((key: string) => void held.delete(key)) as never;
      electron.on("browser-window-created", (_e, win) => {
        win.setOpacity(0);
        win.show = () => win.showInactive();
        (globalThis as any).__panel = win;
      });
    });
    const set = await page.evaluate(
      (key) => window.infinitary.cardOverlay.set({ on: true, key }),
      CARD_OVERLAY_DEFAULT_KEY,
    );
    say(`switch ${JSON.stringify(set)}`);
    const opens = app.waitForEvent("window");
    await app.evaluate(() => {
      for (const run of (globalThis as any).__keys.values()) {
        run();
        break;
      }
    });
    const panel: Page = await opens;
    await expect
      .poll(() =>
        panel.evaluate((a) => document.documentElement.hasAttribute(a), CARD_OVERLAY_ATTRIBUTE),
      )
      .toBe(true);
    await expect(shownCard(panel, cards[0]!.title)).toBeVisible();
    const visible = () =>
      app.evaluate(() => {
        const w = (globalThis as any).__panel;
        return !w.isDestroyed() && w.isVisible();
      });
    await expect.poll(visible, { timeout: 10_000 }).toBe(true);
    await shownEntry(panel).getByRole("button", { name: GO, exact: true }).click();
    await expect(shownCard(panel, cards[1]!.title)).toBeVisible();
    await panel.waitForTimeout(700);
    await panel.screenshot({ path: `${out}/overlay-arrows-${theme}-${STATE}.png` });
    picture(`overlay-arrows-${theme}-${STATE}`);
    if (STATE === "before") return;
    const undo = panel.locator("[data-card-undo]");
    await expect(undo).toBeVisible();
    expect(recorded(dir)).toEqual([]);
    await panel.getByRole("button", { name: "Next card", exact: true }).click();
    await expect(shownCard(panel, cards[2]!.title)).toBeVisible();
    await expect(undo).toBeVisible();
    expect(recorded(dir)).toEqual([]);
    say("panel: › beside Undo showed the third card; Undo still up, nothing recorded");
    await undo.click();
    await expect(shownCard(panel, cards[0]!.title)).toBeVisible();
    expect(recorded(dir)).toEqual([]);
    say("panel: Undo then brought the first card back");
  } finally {
    await launched.close();
  }
});
}

for (const theme of ["dark", "light"] as const)
  test(`phone layout ${theme}`, async () => {
    test.setTimeout(120_000);
    out = scratchDir("infinitary-undo-pictures-");
    const dir = seed();
    const launched = await launchApp({
      userDataDir: dir,
      withMockProvider: true,
      env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
    });
    let browser: Browser | undefined;
    try {
      await setThemeViaSettings(launched.page, theme, { close: true });
      browser = await chromium.launch(chromiumLaunchOptions({}));
      const tab = await browser.newPage({
        viewport: { width: 393, height: 852 },
        deviceScaleFactor: 2,
        hasTouch: true,
        isMobile: true,
        colorScheme: theme,
      });
      await pairTab(launched.app, launched.page, tab);
      await expect(shownCard(tab, cards[0]!.title)).toBeVisible();
      await shownEntry(tab).getByRole("button", { name: GO, exact: true }).tap();
      await expect(shownCard(tab, cards[1]!.title)).toBeVisible();
      await tab.waitForTimeout(700);
      await tab.screenshot({ path: `${out}/phone-arrows-${theme}-${STATE}.png` });
      picture(`phone-arrows-${theme}-${STATE}`);
    } finally {
      await browser?.close();
      await launched.close();
    }
  });
