import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  CLOCK,
  click,
  HOME,
  read,
  shareTheClock,
  strip,
  under,
} from "../../../tests/helpers/sharedClock";
import { shareWorld, TASK } from "../../../tests/helpers/shareTask";
import { commitWorkspace } from "../personal/liveWorkspace";

/**
 * What bringing GitHub's changes in holds to, over every mix of what the
 * person kept to themself, changed since and never shared, and what GitHub
 * changed, at two places of a file, side by side and apart, and over what a
 * crewmate may make of each. From the approved plan: "a change kept to
 * yourself never appears in a version", "a change made on GitHub is never lost
 * without the card naming it", "Nothing is picked silently", and "Afterwards
 * the line in Mine is right without another press". What must hold is worked
 * out from each edit, never from the merge.
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 300_000 });
afterEach(() => vi.unstubAllEnvs());

/** What happened at one place since the first share: GitHub's edit, and the person's kept and unshared lines. */
type Place = { github: "left" | "inserted" | "changed"; kept: boolean; unshared: boolean };
type Case = readonly [Place, Place];

const PLACES: Place[] = (["left", "inserted", "changed"] as const).flatMap((github) =>
  [false, true].flatMap((kept) => [false, true].map((unshared) => ({ github, kept, unshared }))),
);
const CASES = new Map<string, Case>(
  PLACES.flatMap((one, i) =>
    PLACES.map((two, j) => [`case-${i}-${j}.txt`, [one, two]] as [string, Case]),
  ),
);

const said = (who: string, at: number) => `${who}, at place ${at}`;
const line = {
  was: (at: number) => said("as first shared", at),
  github: (at: number) => said("changed on GitHub", at),
  kept: (at: number) => said("kept to myself", at),
  unshared: (at: number) => said("not shared yet", at),
};
type Lines = (place: Place, at: number) => string[];
const first: Lines = (_, at) => [line.was(at)];
const saved: Lines = ({ kept }, at) => [line.was(at), ...(kept ? [line.kept(at)] : [])];
const owned: Lines = (place, at) => [
  ...saved(place, at),
  ...(place.unshared ? [line.unshared(at)] : []),
];
const theirs: Lines = ({ github }, at) => [
  ...(github === "changed" ? [] : [line.was(at)]),
  ...(github === "left" ? [] : [line.github(at)]),
];

/** What a crewmate makes of a file: as the command wrote it, or one side alone. */
const MAKES = ["as written", "GitHub's alone", "the person's alone"] as const;

it.each([true, false].flatMap((apart) => MAKES.map((makes) => ({ apart, makes }))))(
  "loses nothing in silence and keeps what is private private: places apart $apart, files $makes",
  async ({ apart, makes }) => {
    const world = shareWorld();
    const text = (lines: Lines, [one, two]: Case) =>
      `${["top of the file", ...lines(one, 0), ...(apart ? ["between, one", "between, two"] : []), ...lines(two, 1), "end of the file"].join("\n")}\n`;
    const every = (lines: Lines) =>
      Object.fromEntries([...CASES].map(([path, one]) => [path, text(lines, one)]));
    const own = (path: string) => join(world.workspace, CLOCK.id, path);
    const write = (files: Record<string, string>, to = own) => {
      for (const [path, bytes] of Object.entries(files)) writeFileSync(to(path), bytes);
    };
    const wrong: string[] = [];
    const judge = (path: string, why: string | false) => {
      if (why) wrong.push(`${path} ${JSON.stringify(CASES.get(path))}: ${why}`);
    };
    const named = (words = "") => new Set(words.match(/case-\d+-\d+\.txt/g));

    await shareTheClock(world, every(first));
    write(every(saved));
    await commitWorkspace(world.workspace, "Lines of my own.");
    const seen = (await world.copies.view(false)).items[0]?.copy?.yours?.seen ?? "";
    expect(await world.copies.change({ act: "keep", item: CLOCK, seen })).toEqual({ done: true });
    write(every(owned));
    await commitWorkspace(world.workspace, "Lines nobody has yet.");
    world.hub.commit(HOME, "main", every(theirs), "Lines of someone else's");

    // Bringing in: whatever a file loses is refused until words say so, and those words are on the card.
    const started = await world.share.bring({ folder: join(world.root, "bring"), item: CLOCK.id });
    expect(started.refused, started.text).toBeUndefined();
    const { folder } = started.data as { folder: string };
    const inFolder = (path: string) => join(folder, path);
    if (makes !== "as written") write(every(makes === "GitHub's alone" ? theirs : owned), inFolder);
    const made = Object.fromEntries([...CASES.keys()].map((path) => [path, read(inFolder(path))]));
    const draft = { folder, item: CLOCK.id, says: ["Lines changed."], reach: "Nothing more." };
    const silent = await world.share.bringDraft({ ...draft, settles: [] });
    const told = named(silent.text);
    const words = (path: string) => `This is how ${path} was settled.`;
    let lost = 0;
    for (const [path, one] of CASES) {
      const lines = new Set(made[path]?.split("\n"));
      const loses = one.some(
        ({ github, kept, unshared }, at) =>
          (github !== "left" && !lines.has(line.github(at))) ||
          (github === "changed" && lines.has(line.was(at))) ||
          (kept && !lines.has(line.kept(at))) ||
          (unshared && !lines.has(line.unshared(at))),
      );
      if (loses) lost++;
      judge(path, loses && !told.has(path) && "loses a change, and nothing said so");
      const calm = one.every((at) => at.github === "left" || !(at.kept || at.unshared));
      judge(
        path,
        makes === "as written" && apart && calm && told.has(path) && "said to clash, and does not",
      );
    }
    expect(wrong).toEqual([]);
    expect(lost).toBeGreaterThan(40);
    const answer = await world.share.bringDraft({
      ...draft,
      settles: [...told].map((path) => ({ path, words: words(path) })),
    });
    const html = await strip(world, answer);
    const settled =
      under(html, "Changed on both sides") + under(html, "Left out or changed on the way in");
    for (const path of told) judge(path, !settled.includes(words(path)) && "is not on the card");
    for (const [path, bytes] of Object.entries(every(owned)))
      judge(path, read(own(path)) !== bytes && "changed before the click");

    // The click: the person's copy is what the card held, and Mine calls theirs only what they never shared.
    expect((await click(world, answer)).ok).toBe(true);
    const now = await world.copies.drafting(TASK, undefined, CLOCK.id);
    const link = world.copies.linkedShare(CLOCK);
    if (!now?.state || !link?.own) throw new Error("the clock is linked no more");
    const since = new Set((await world.copies.ownSince(now.place, link.own, now.state))?.files);
    expect((await world.copies.view(false)).items[0]?.copy?.theirs).toBeUndefined();
    for (const [path, one] of CASES) {
      judge(path, read(own(path)) !== made[path] && "is not what the card held");
      const waits = one.some(
        ({ unshared }, at) => unshared && made[path]?.includes(line.unshared(at)),
      );
      const none = one.every(({ unshared }) => !unshared);
      judge(
        path,
        waits && !since.has(path) && "holds a change never shared, and Mine calls it level",
      );
      judge(path, none && since.has(path) && "holds nothing unshared, and Mine calls it changed");
    }

    // A version made afterwards: none of the kept lines, and all of GitHub's.
    const next = await world.share.version({ folder: join(world.root, "next"), item: CLOCK.id });
    expect(next.refused, next.text).toBeUndefined();
    const version = (next.data as { folder: string }).folder;
    const at = (path: string) => join(version, path);
    for (const [path, one] of CASES) {
      const lines = new Set(read(at(path)).split("\n"));
      one.forEach(({ github }, place) => {
        judge(path, lines.has(line.kept(place)) && "starts a version with a kept line");
        judge(
          path,
          github !== "left" &&
            !lines.has(line.github(place)) &&
            "starts a version without GitHub's",
        );
      });
    }
    // One that takes the person's own files whole is stopped at each file that still has a kept line.
    write(made, at);
    const manifest = JSON.parse(read(at("manifest.json")));
    writeFileSync(at("manifest.json"), JSON.stringify({ ...manifest, version: "1.0.1" }));
    const whole = (settles: { path: string; words: string }[]) =>
      world.share.draft({
        folder: version,
        item: CLOCK.id,
        meantPublic: [],
        note: "Lines changed.",
        changed: ["Lines changed."],
        settles,
      });
    let held = await whole([]);
    if (!held.text?.includes("keeps this change to themself"))
      held = await whole([...named(held.text)].map((path) => ({ path, words: "Settled." })));
    const stopped = named(held.text?.split("Take these lines out of your copy")[1]);
    for (const [path, one] of CASES) {
      const holds = one.some(({ kept }, place) => kept && made[path]?.includes(line.kept(place)));
      judge(path, holds && !stopped.has(path) && "holds a kept line, and no version is stopped");
    }
    expect(wrong).toEqual([]);
  },
);
