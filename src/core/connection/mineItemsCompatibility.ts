import type { MineItem } from "@shared/listingShare";
import type { CopiesView } from "@shared/sharedCopies";
import { contractChange, listsChange } from "./contractChanges";

/**
 * What Mine's items gained after its answers were first published
 * (`community-adds.md`, `linked-copies.md`, `bring-shared-changes.md`). A view
 * from before one of these changes reads its answer strictly, so one field it
 * does not know would leave its whole Mine unread.
 */
const COMMUNITY_ADDS = contractChange("community-adds");
const LINKED_COPIES = contractChange("linked-copies");
const BRINGS_SHARED = contractChange("bring-shared-changes");

/** An item as such a view reads it: without its add count or its listing's id, and one that brings changes in as being shared. */
function itemFor<T extends MineItem>(item: T, changes: readonly string[] | null | undefined): T {
  const { adds, listing, bringing, ...known } = item;
  return {
    ...known,
    ...(adds && listsChange(changes, COMMUNITY_ADDS) ? { adds } : {}),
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
