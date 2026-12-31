import type { MineItem } from "@shared/listingShare";
import type { CopiesView } from "@shared/sharedCopies";
import { contractChange, listsChange } from "./contractChanges";

/**
 * What Mine's items gained after its answers were first published
 * (`linked-copies.md`, `bring-shared-changes.md`). A view from before either
 * change reads its answer strictly, so one field it does not know would leave
 * its whole Mine unread.
 */
const LINKED_COPIES = contractChange("linked-copies");
const BRINGS_SHARED = contractChange("bring-shared-changes");

/** An item as such a view reads it: without its listing's id, and one that brings changes in as being shared. */
function itemFor<T extends MineItem>(item: T, changes: readonly string[] | null | undefined): T {
  const { listing, bringing, ...known } = item;
  return {
    ...known,
    ...(listing !== undefined && listsChange(changes, LINKED_COPIES) ? { listing } : {}),
    ...(bringing && listsChange(changes, BRINGS_SHARED) ? { bringing } : {}),
  } as T;
}

export function mineItemsFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (channel === "inf:settings:listings:mine")
    return (value as MineItem[]).map((item) => itemFor(item, changes));
  if (channel !== "inf:settings:listings:copies") return value;
  const view = value as CopiesView;
  return { ...view, items: view.items.map((item) => itemFor(item, changes)) };
}
