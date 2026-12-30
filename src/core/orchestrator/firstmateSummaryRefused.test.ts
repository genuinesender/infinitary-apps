/**
 * The first mate whose provider refuses to summarize its conversation
 * (outside issues #2815 and #3701). The approved goal: "that conversation ends
 * and the first mate or crewmate goes on in a fresh one, told once", said as a
 * conversation that could not be summarized and never as the model's refusal.
 */
import { expect, it, vi } from "vitest";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import { refusedInstall } from "../../../tests/helpers/firstmateRefusal";
import { writesFeedLine } from "../../shared/feedRule";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

const REFUSED =
  'The provider refused to summarize this conversation, so it ends here and the request was not sent. Summarization failed: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Not enough free memory to read this prompt."}}';

type Install = ReturnType<typeof refusedInstall>;
/** The feed's lines for the turn's failure and the conversation that takes over. */
const told = (t: Install) =>
  t.events.flatMap((event) =>
    (event.type === "firstmate_note" || event.type === "turn_failed") && writesFeedLine(event)
      ? [event.type === "firstmate_note" ? event.text : event.error]
      : [],
  );

it("answers the kept message in a fresh conversation, told once that the last could not be summarized", async () => {
  const t = refusedInstall();
  await t.agent.converse("which tasks are open?");
  await tick();
  await t.refuseSummary(REFUSED);

  expect(t.sessions).toHaveLength(2);
  const opening = t.last().prompts.join("\n");
  expect(opening).toContain("which tasks are open?");
  expect(opening).toContain(
    "The provider refused to summarize the previous conversation, so it could not go on.",
  );
  expect(opening).not.toContain("context limit");
  expect(told(t)).toEqual([
    "Your first mate's conversation could not be summarized, so it carries on in a new conversation.",
  ]);
  expect(t.card()).toBeUndefined();
  await t.answer("Two are open.");
  expect(t.rows()).toEqual([]);
});

it("says on its card that the conversation could not be summarized when the fresh one fails so too, and never calls the model refused", async () => {
  const t = refusedInstall();
  await t.agent.converse("which tasks are open?");
  await tick();
  await t.refuseSummary(REFUSED);
  await t.refuseSummary(REFUSED);

  expect(t.sessions).toHaveLength(2);
  expect(told(t)).toHaveLength(1);
  // The failure card shows the turn's own words, as it does for every failure.
  expect(t.card()?.body).toContain("The provider refused to summarize this conversation");
  expect(t.card()?.body).not.toContain("refused your first mate");
  expect(t.waitingWords()).toContain("which tasks are open?");
});
