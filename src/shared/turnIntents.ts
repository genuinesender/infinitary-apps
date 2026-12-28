import type { IntentEvidence } from "./intents";
import type { LastRound, LastTurn } from "./lastTurn";

/**
 * The messages' half of the intent table (./intents.ts): the last turn above
 * the message box with a sent message or a take back drawn over it, as the
 * phone draws them (`ios/.../PhoneIntents.swift`). The fixture both replay is
 * `PhoneIntents.json`, its `turns`.
 */

/** A round of the last turn as a window draws it: one of the home's, or a message on its way there. */
export type ShownRound = LastRound & { sending?: true };
export type ShownTurn = ShownRound & { previous?: ShownRound | null | undefined };

/** The words and files of a message as its round shows them. */
export type SentWords = Pick<LastRound, "you" | "files" | "words">;

/**
 * The last turn a message was sent after, which the home's next turn follows.
 * An older home names no message, so its words and the ones before them stand in.
 */
export type TurnMark = { you: string; ask?: string; previous?: string } | null;

export type TurnIntent =
  | { kind: "send"; round: SentWords; before: TurnMark; replaces?: string }
  | { kind: "takeBack"; ask: string };

export function turnMark(turn: LastTurn | null): TurnMark {
  if (!turn) return null;
  return {
    you: turn.you,
    ...(turn.askId ? { ask: turn.askId } : {}),
    ...(turn.previous ? { previous: turn.previous.you } : {}),
  };
}

/** The message that followed `before`, as its own mark, or nothing while none has. */
export function turnAfter(before: TurnMark, turn: LastTurn | null): TurnMark | undefined {
  if (!turn) return undefined;
  const now = turnMark(turn) as NonNullable<TurnMark>;
  const older = turn.previous;
  if (now.ask && (before === null || before.ask)) {
    if (before?.ask === now.ask) return undefined;
    // Two or more messages later, the older of the two drawn is the first known to follow it.
    if (older?.askId && older.askId !== before?.ask)
      return { you: older.you, ask: older.askId, ...(before ? { previous: before.you } : {}) };
    return now;
  }
  const moved = now.you !== before?.you || now.previous !== before?.previous;
  return moved && older?.you === before?.you ? now : undefined;
}

const roundsOf = (turn: LastTurn): LastRound[] => [turn, ...(turn.previous ? [turn.previous] : [])];

export function turnEvidence(intent: TurnIntent, turn: LastTurn | null): IntentEvidence {
  if (!turn) return "lacks";
  if (intent.kind === "send") return turnAfter(intent.before, turn) ? "holds" : "lacks";
  const round = roundsOf(turn).find((each) => each.askId === intent.ask);
  if (!round) return "void";
  return round.takenBack ? "holds" : "lacks";
}

/** The turn with the message `ask` marked taken back, wherever it stands. */
export function markedTakenBack<T extends LastTurn>(turn: T | null, ask: string): T | null {
  if (turn?.askId === ask) return { ...turn, takenBack: true };
  if (turn?.previous?.askId === ask)
    return { ...turn, previous: { ...turn.previous, takenBack: true } };
  return turn;
}

/** The last turn a window shows: the home's own, itself, while nothing is drawn over it. */
export function foldTurn(turn: LastTurn | null, intents: readonly TurnIntent[]): ShownTurn | null {
  let shown: ShownTurn | null = turn;
  for (const intent of intents) {
    if (intent.kind === "takeBack") {
      shown = markedTakenBack(shown, intent.ask);
      continue;
    }
    const before = intent.replaces ? markedTakenBack(shown, intent.replaces) : shown;
    const { previous: _older, ...round } = before ?? {};
    shown = {
      ...intent.round,
      reply: null,
      sending: true,
      previous: before ? (round as ShownRound) : null,
    };
  }
  return shown;
}
