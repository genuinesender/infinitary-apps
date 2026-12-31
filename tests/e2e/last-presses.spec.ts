import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FORM_RESEND_CAPTAIN_WORDS } from "../../src/core/browser/taskBrowsers";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { BACKGROUND_RETRY } from "../../src/renderer/src/personal/panelBoundaryWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { TAKE_CONTROL_LABEL } from "../../src/shared/taskBrowser";
import { seedGrokVoicePicked } from "../helpers/liveVoiceHome";
import { scratchDir } from "../helpers/scratchDirs";
import { shareService, shareViewer } from "../helpers/shareViewer";
import { panelBody } from "./frames";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { openPanelStatus } from "./panelStatus";
import { measured, PERF_TAG } from "./perf";
import { regionShot, windowShot } from "./pictures";
import { seedPersonalWorkspace } from "./personalFixtures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { nowFrame, openRecord, pressRow, recordCard, taskFact } from "./rails";
import {
  TASK_BROWSER_READY_WORDS,
  TASK_BROWSER_WATCH_MARKER,
  taskBrowserJourneys,
} from "./scenarios/taskBrowserJourneys";
import { SHOWN_ENTRY, showCard, shownCard, shownEntry, stageAtRest } from "./stack";
import { browserView, clickOnPage } from "./taskBrowser";
import {
  distantHome,
  drawnAfter,
  HOME,
  HOME_NAME,
  inReach,
  type LinkSpeed,
  outOfReach,
} from "./twoComputers";
import { focusOn, pressKey } from "./windowKeys";

/**
 * The last window presses show at once (primitives/predicted-changes.md). The
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. [...] many other
 * interactions throughout the app as well."
 *
 * Two apps, each with its own data, as two computers; the second controls the
 * first mate on the first through a link this journey holds and cuts. A press
 * is made while the link carries nothing, so what the window then shows can
 * only be its own drawing.
 *
 * Promised result: a Tasks row whose card is put aside shows that card, a
 * share switch stands at its new value and a removed note is gone, with
 * nothing yet at the first mate's computer; a press only that computer can
 * judge, in a task's browser, a panel or a call on another device, reads as
 * working and draws nothing as done; one not made says why where it was
 * pressed. Data: tasks with a card put aside, a shared card with a note, a
 * panel with background work, a crewmate's browser and a call. Completion
 * signal: the first mate's own cards, link, panel store and call, read at its
 * computer. Platform prerequisites: none beyond a desktop; the voice and the
 * share service are stand-ins. Shared resources: none.
 */

const PROJECT = "repo-harbour";
const SHARED = "Choose the survey's first harbour";
const NOTE = "Start with the north basin";
const PANEL = "phone-tally";
const PANEL_SOURCE = join(process.cwd(), "tests", "fixtures", "phone-panels", PANEL);
const legCard = (leg: string) => `Which buoy marks ${leg}?`;

type Two = Awaited<ReturnType<typeof harbour>>;

/**
 * Each of `legs` is a task whose question was put aside at the first mate's
 * computer. `voice` signs that computer in to the voice stand-in's
 * subscription, which its crew would then work on too.
 */
async function harbour(
  legs: readonly string[],
  { link, voice: calls = false }: { link?: LinkSpeed; voice?: boolean } = {},
) {
  const userDataDir = scratchDir("infinitary-last-presses-");
  const { repoDir } = seedRepo(userDataDir);
  if (calls) seedGrokVoicePicked(userDataDir);
  seedPersonalWorkspace(userDataDir, PANEL_SOURCE, PANEL);
  const db = openDatabase(userDataDir);
  const keys = new Map<string, string>();
  try {
    seedProject(db, { id: PROJECT, path: repoDir, name: "harbour", key: "HAR", runsOn: null });
    const tasks = new TaskService({ db, strict: true });
    const cards = new CardStore(db);
    const card = { meta: "crewmate", author: "crewmate", priority: 20, status: "ready" } as const;
    cards.upsert({
      ...card,
      id: "shared",
      title: SHARED,
      createdAt: Date.now(),
      body: "<p>The survey boat leaves on the morning tide.</p>",
      actions: [{ id: "north", label: "The north basin", default: true }],
    });
    legs.forEach((leg, index) => {
      const worktreeDir = join(userDataDir, "worktrees", leg);
      mkdirSync(worktreeDir, { recursive: true });
      const { key } = seedTask(tasks, {
        id: leg,
        title: `Sound ${leg}`,
        repoId: PROJECT,
        status: "idle",
        worktreeDir,
        intent: { goal: `Sound ${leg}.`, userWords: `Sound ${leg}.` },
      });
      keys.set(leg, key);
      cards.upsert({
        ...card,
        id: `card-${leg}`,
        taskId: leg,
        title: legCard(leg),
        createdAt: Date.now() + index + 1,
        minimized: true,
        body: "<p>Two buoys carry the same number.</p>",
        actions: [{ id: "red", label: "The red one", default: true }],
      });
    });
  } finally {
    db.close();
  }
  const share = await shareService();
  share.standIn.previews = true;
  const voice = new VoiceStandIn();
  const env = {
    ...HOME,
    INFINITARY_SHARE_SERVICE_URL: share.address,
    INFINITARY_LIVE_VOICE_GROK_URL: await voice.start(),
  };
  const servicesClose = () => Promise.all([share.close(), voice.stop()]);
  const two = await distantHome(
    () => launchApp({ userDataDir, withMockProvider: true, scenarios: [taskBrowserJourneys], env }),
    link,
  ).catch(async (error: unknown) => {
    await servicesClose();
    throw error;
  });
  await resizeWindow(two.view.app, two.page, { width: 1600, height: 900 });
  const { close } = two;
  return Object.assign(two, {
    share,
    key: (leg: string) => keys.get(leg) as string,
    close: async () => {
      await close();
      await servicesClose();
    },
  });
}

/** The card on screen: one the stage chose and still holds unseen until its body draws is not. */
const shownId = (id: string) =>
  `[data-card-layer] [data-card-presentation][data-card-revealed] > [data-stage-entry="shown"][data-stage-entry-id="${id}"]`;
/** Under the time after which the stage shows a card that waits as it is (`HOLD_LIMIT_MS`). */
const BEFORE_THE_HOLD_ENDS = { timeout: 2_000 };
/**
 * Once the window has the cards it asks for each put-aside one's thread, which it draws the card
 * with. The link keeps the order of what it carries, so this later read is answered after those.
 */
async function threadsRead(page: Page): Promise<void> {
  await expect(shownCard(page, SHARED)).toBeVisible();
  await page.evaluate(() => window.infinitary.cards.thread("shared"));
}
/**
 * The shown card takes the keyboard from the Tasks panel as it arrives. A row's scripted press
 * counts only while that panel holds it, so the next one waits for this.
 */
const heldByCard = (page: Page, id: string) => expect(page.locator(shownId(id))).toBeFocused();
const asideAtHome = async (two: Two, id: string) =>
  (await two.home.page.evaluate(() => window.infinitary.cards.list())).find(
    (card) => card.id === id,
  )?.minimized === true;

const sharePanel = (page: Page) => page.locator("[data-share-panel]");
const switchNamed = (name: string, on: boolean) =>
  `[data-share-panel] [role="switch"][aria-label=${JSON.stringify(name)}][aria-checked="${on}"]`;
const decisionSwitch = (page: Page) =>
  sharePanel(page).getByRole("switch", { name: m.cardShareShowDecision() });
const postSwitch = (page: Page) =>
  sharePanel(page).getByRole("switch", { name: m.cardSharePosts() });
const homeLink = (two: Two) =>
  two.home.page.evaluate(
    async () => (await window.infinitary.cardLinks.card("shared")).link?.showDecision,
  );
const homeNotes = async (two: Two) =>
  (await two.home.page.evaluate(() => window.infinitary.cardLinks.input("shared")))?.now.length;

async function openShare(page: Page): Promise<void> {
  await showCard(page, SHARED);
  await stageAtRest(page);
  await shownEntry(page)
    .locator("[data-card-share]")
    .getByRole("button", { name: m.cardShareMenu() })
    .click();
  await page.getByRole("menuitem", { name: m.cardShareOpen() }).click();
  await expect(postSwitch(page)).toBeVisible();
}
const closeShare = (page: Page) =>
  sharePanel(page).getByRole("button", { name: m.cardShareClose(), exact: true }).click();

/** Shares the card from the controlling window, and gives the address a reader opens. */
async function share(page: Page): Promise<string> {
  await openShare(page);
  await sharePanel(page).locator("[data-share-create]").click();
  const url = sharePanel(page).locator("[data-share-link-url]");
  await expect(url).toHaveText(/#[A-Za-z0-9_-]{43}$/);
  return (await url.textContent()) ?? "";
}

const notesView = (page: Page) => page.locator('[data-link-input-panel="shared"]');
const notes = (page: Page) => notesView(page).locator("[data-link-note]");
const removeNote = (page: Page) =>
  notes(page).first().getByRole("button", { name: m.cardLinkNoteRemove() });
async function openNotes(page: Page, count: number): Promise<void> {
  await shownEntry(page).locator('[data-card-link-input="shared"]').click();
  await expect(notes(page)).toHaveCount(count);
}

/**
 * A page whose crewmate finishes with it at once, so its browser stands open and nobody drives. Its
 * link leads to a second page, and its form to an answer the browser never asks for twice.
 */
async function servePage() {
  const server = createServer((request, response) => {
    const plain = request.url === "/ready";
    response.writeHead(200, { "content-type": plain ? "text/plain" : "text/html; charset=utf-8" });
    response.end(
      plain
        ? "yes"
        : `<!doctype html><title>Sign up</title><label>Name <input id="name"></label>
           <button id="send">Send</button><p>${TASK_BROWSER_READY_WORDS}</p><p id="out"></p>
           <a id="next" href="/next">Next page</a>
           <form method="post" action="/kept"><button id="keep">Keep the draft</button></form>
           <script>document.getElementById("send").onclick = () => {
             document.getElementById("out").textContent = "Thanks, " + document.getElementById("name").value;
           };</script>`,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Takes the page of a browser nobody drives. */
async function takeControl(view: Locator) {
  await expect(view).toHaveAttribute("data-browser-state", "nobody", { timeout: 30_000 });
  await view.getByRole("button", { name: TAKE_CONTROL_LABEL }).click();
  await expect(view).toHaveAttribute("data-browser-state", "captain");
}

/** Has a crewmate open `url`, then shows its browser here with the person holding the page. */
async function holdBrowser(two: Two, url: string) {
  const { home, page } = two;
  const title = `${TASK_BROWSER_WATCH_MARKER}${url} as Sam`;
  await promptInput(home.page).fill(`${SPAWN_PROMPT_MARKER} ${title}`);
  await promptInput(home.page).press("Enter");
  const task = () =>
    home.page.evaluate(async (wanted) => {
      const row = (await window.infinitary.tasks.board()).tasks.find((one) => one.title === wanted);
      return row ? window.infinitary.tasks.detail(row.id) : null;
    }, title);
  await expect.poll(async () => (await task())?.outcome ?? "", { timeout: 90_000 }).toMatch(/\S/);
  const made = await task();
  if (!made) throw new Error("The crewmate's task is not on the board.");
  await openRecord(page, made.key, made.id);
  await taskFact(recordCard(page), "browser").locator("[data-browser-open]").click();
  const view = browserView(page, made.id);
  await takeControl(view);
  return { id: made.id, view };
}
type Browser = Awaited<ReturnType<typeof holdBrowser>>;
const moveButton = ({ view }: Browser, name: string) => view.getByRole("button", { name });
const reload = (browser: Browser) => moveButton(browser, m.cardBrowserReload());
/** The address of the browser's page, as the first mate's computer has it. */
const pageAtHome = (two: Two, { id }: Browser) =>
  two.home.page.evaluate(async (task) => {
    const fact = (await window.infinitary.tasks.detail(task))?.browser;
    return fact?.state === "open" ? fact.url : null;
  }, id);
const working = ({ view }: Browser) => view.locator("[data-working]");
const openAgain = ({ view }: Browser) => view.locator("[data-browser-open-again] button");
async function openStop(page: Page, { view }: Browser) {
  await view.locator('[aria-haspopup="menu"]').click();
  return page.locator('[role="menu"] [data-menu-item="stop"]');
}

const tally = (page: Page, words: string) =>
  panelBody(page, PANEL).getByRole("button", { name: words });
const PANEL_WORKING = `[data-side-panel="${PANEL}"] [data-side-panel-running]`;

const CALL = '[data-other-call="row"]';
/** Starts a call in the first mate's own window, which the controlling one then names. */
async function callAtHome({ home, page }: Two): Promise<void> {
  await pressKey(home.page.getByRole("button", { name: m.uiCallStart() }), "Enter");
  await expect(home.page.locator("[data-call-row]")).toHaveAttribute("data-call-row", "live", {
    timeout: 30_000,
  });
  await expect(page.locator(CALL)).toContainText(HOME_NAME);
}


/** A throwaway: photographs each press while the link carries nothing, then fails so the run keeps the pictures. */
const settle = (page: Page) => page.waitForTimeout(700);
type Shots = { page: Page; link: Two["link"]; problems: string[] };
async function held(
  { page, link, problems }: Shots,
  name: string,
  region: () => Locator | null,
  press: () => Promise<void>,
) {
  link.hold("to the home");
  try {
    await press();
    await settle(page);
    const path = test.info().outputPath(`${name}.png`);
    await page.evaluate(() => {
      document.querySelectorAll('[data-share-panel] [role="switch"]').forEach((one, _i, all) => {
        if (one === all[all.length - 1]) one.scrollIntoView({ block: "center" });
      });
    });
    const at = region();
    if (at) await regionShot(at, path);
    else await windowShot(page, path);
  } catch (error) {
    problems.push(`${name}: ${String(error).slice(0, 600)}`);
  } finally {
    link.release();
  }
  await settle(page);
  await page.waitForTimeout(1_500);
}
const part = async (problems: string[], name: string, run: () => Promise<void>) => {
  try {
    await run();
    console.log(`[part] ${name}: passed`);
  } catch (error) {
    problems.push(`${name}: ${String(error).slice(0, 900)}`);
  }
};

test("pictures of the last presses", async () => {
  test.setTimeout(900_000);
  const two = await harbour(["leg-one"]);
  const problems: string[] = [];
  const { page, link, key } = two;
  const shots = { page, link, problems };
  await part(problems, "row", () =>
    held(shots, "tasks-row", () => null, () => pressRow(page, key("leg-one"))),
  );
  await part(problems, "share", async () => {
    const url = await share(page);
    await held(shots, "share-switch", () => sharePanel(page), () => decisionSwitch(page).click());
    await held(shots, "share-posts", () => sharePanel(page), () => postSwitch(page).click());
    await closeShare(page);
    const reader = await shareViewer(two.share.address, url, "Ana");
    await reader.note(NOTE);
    await reader.note(`${NOTE} again`);
    await openNotes(page, 2);
    await held(shots, "note-removed", () => notesView(page), () => removeNote(page).click());
    reader.close();
    await page.keyboard.press("Escape");
    await openShare(page);
    await two.home.page.evaluate(async () => {
      const { link: open } = await window.infinitary.cardLinks.card("shared");
      if (open) await window.infinitary.cardLinks.end(open.id);
    });
    link.hold("to the home");
    await decisionSwitch(page).click();
    link.release();
    await page.waitForTimeout(2_000);
    await decisionSwitch(page).scrollIntoViewIfNeeded().catch(() => {});
    await regionShot(sharePanel(page), test.info().outputPath("share-refused.png"));
  });
  await two.close();

  const calling = await harbour([], { voice: true });
  await part(problems, "panel", async () => {
    const { page, link } = calling;
    const shots = { page, link, problems };
    await expect(panelBody(page, PANEL).getByText("Tally 0")).toBeVisible({ timeout: 30_000 });
    const panel = () => page.locator(`[data-side-panel="${PANEL}"]`);
    await held(shots, "panel-button", panel, () => pressKey(tally(page, "Add one"), "Enter"));
    await pressKey(tally(page, "End work"), "Enter");
    const details = await openPanelStatus(page, PANEL);
    await held(shots, "panel-try-again", () => details, () =>
      pressKey(details.getByRole("button", { name: BACKGROUND_RETRY }), "Enter"),
    );
    await page.keyboard.press("Escape");
    await callAtHome(calling);
    await held(shots, "end-other-call", () => page.locator(CALL), () =>
      pressKey(page.locator(`${CALL} [data-call-end]`), "Enter"),
    );
  });
  await part(problems, "refused mark", async () => {
    const { page, link } = calling;
    await pressKey(tally(page, "End work"), "Enter");
    const details = await openPanelStatus(page, PANEL);
    link.hold("to the home");
    await pressKey(details.getByRole("button", { name: BACKGROUND_RETRY }), "Enter");
    link.cut();
    link.release();
    await page.waitForTimeout(1_000);
    await inReach(page);
    await settle(page);
    await regionShot(details, test.info().outputPath("panel-refused.png"));
  });
  await calling.close();

  const browsing = await harbour([]);
  const site = await servePage();
  await part(problems, "browser", async () => {
    const { page, link } = browsing;
    const shots = { page, link, problems };
    const browser = await holdBrowser(browsing, site.url);
    await held(shots, "browser-reload", () => browser.view, () => reload(browser).click());
    const stop = await openStop(page, browser);
    await held(shots, "browser-close-page", () => browser.view, () => stop.click());
    await held(shots, "browser-open-again", () => browser.view, () => openAgain(browser).click());
  });
  await browsing.close();
  site.close();
  expect(problems, "the pictures are kept").toEqual(["stopped on purpose"]);
});

