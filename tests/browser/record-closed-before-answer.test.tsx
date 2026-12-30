import * as m from "@shared/i18n/messages.generated";
import type { InvokeResponse } from "@shared/ipc";
import { LOST_ANSWER } from "@shared/lostAnswer";
import { beforeAll, beforeEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { type FakeBridge, fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * "A press that was not made says so where it was made" (primitives/predicted-changes.md, "Failure
 * and recovery"): a record that left the screen before its tag or its model was answered can say
 * nothing, so the line below the message box says why the change was not made. One kept behind the
 * task's Crewmate tab does not say it again as it returns, and one still open says it itself.
 */

const TASK = "summary-tags-crew";
const REFUSAL = "This task changed while you edited its tags.";

const record = () => document.querySelector<HTMLElement>(`[data-task-record="${TASK}"]`);
const belowMessageBox = () =>
  document.querySelector('[data-composer-notice="press"] span')?.textContent ?? null;
const inRecord = () => record()?.querySelector('[role="alert"]')?.textContent ?? null;

let bridge: FakeBridge;
/** Answers the change under way as the first mate's computer, or the link, would. */
let refuse: (text: string) => void;
let lose: () => void;

const held = () =>
  new Promise<{ ok: false; text: string }>((resolve, reject) => {
    refuse = (text) => resolve({ ok: false, text });
    lose = () => reject(Object.assign(new Error("The connection went."), { name: LOST_ANSWER }));
  });

beforeAll(async () => {
  const home = subscribed(await seededHome({ tags: ["defect"] }));
  bridge = fakeBridge(home);
  const detailOf = home["inf:tasks:detail"];
  if (typeof detailOf !== "function") throw new Error("The seeded home answers its task's record");
  bridge.answer("inf:tasks:detail", async (id) => ({
    ...(await detailOf(id)),
    model: "tide-large",
    tier: "medium",
    modelSwitchable: true,
  }));
  const options: InvokeResponse<"inf:task:switch-options"> = {
    ok: true,
    chosen: { level: "medium" },
    levels: [{ level: "low", auto: { key: "tide/small", name: "Tide Small" }, models: [] }],
  };
  bridge.answer("inf:task:switch-options", options);
  bridge.answer("inf:task:tags", held);
  bridge.answer("inf:task:switch-model", held);
  await openSize();
  await openWindow(bridge);
});

const shell = async () =>
  (await import("../../src/renderer/src/app/store")).useShellStore.getState();

beforeEach(async () => {
  (await shell()).dismissPressNotice();
  (await shell()).openRecord(TASK);
  await expect.poll(() => record()?.querySelector("[data-record-tags] button")).toBeTruthy();
});

async function closeRecord(): Promise<void> {
  (await shell()).closeTaskRecord(TASK);
  await expect.poll(async () => (await shell()).records).toEqual([]);
}

async function untick(): Promise<void> {
  const sent = bridge.requests("inf:task:tags").length;
  await userEvent.click(record()?.querySelector("[data-record-tags] button") as HTMLElement);
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: /^defect/ }));
  await expect.poll(() => bridge.requests("inf:task:tags").length).toBe(sent + 1);
  await userEvent.keyboard("{Escape}");
}

test("a tag refused after its record was closed is said below the message box", async () => {
  await untick();
  await closeRecord();
  expect(belowMessageBox()).toBeNull();
  refuse(REFUSAL);
  await expect.poll(belowMessageBox).toBe(REFUSAL);
});

test("a tag refused while its record waits behind the Crewmate tab is said below the message box alone", async () => {
  await untick();
  const kept = record();
  (await shell()).openCrewmateView(TASK);
  await expect.poll(() => document.querySelector(`[data-task-crewmate="${TASK}"]`)).toBeTruthy();
  await stageAtRest();
  refuse(REFUSAL);
  await expect.poll(belowMessageBox).toBe(REFUSAL);
  (await shell()).openRecord(TASK);
  await stageAtRest();
  // Still the record that was pressed: one drawn anew would have no refusal to say.
  expect(record()).toBe(kept);
  await expect
    .poll(() => record()?.querySelector('[data-task-fact="tags"]')?.textContent)
    .toContain("defect");
  expect(inRecord()).toBeNull();
});

test("a tag refused while its record is open is said there alone", async () => {
  await untick();
  refuse(REFUSAL);
  await expect.poll(inRecord).toBe(REFUSAL);
  expect(belowMessageBox()).toBeNull();
});

test("a model switch lost after its record was closed is said below the message box", async () => {
  await userEvent.click(record()?.querySelector("[data-record-model-menu]") as HTMLElement);
  await userEvent.click(page.getByRole("menuitem", { name: m.uiSlotLow() }));
  await userEvent.click(page.getByRole("menuitemradio", { name: /Tide Small/ }));
  await expect
    .poll(() => bridge.requests("inf:task:switch-model"))
    .toEqual([[TASK, { level: "low" }]]);
  await closeRecord();
  lose();
  await expect.poll(belowMessageBox).toBe(m.phoneJoinUnconfirmed());
});
