import type { GithubGatewayService } from "../orchestrator/githubGateway";
import type { Ticker } from "../orchestrator/ticker";
import type { PersonalExtensions } from "../personal/personalExtensions";
import type { TaskService } from "../tasks/taskService";
import type { ShareHost } from "./shareCommand";
import { SharedCopies, type SharedCopiesParts } from "./sharedCopies";
import { SharedCopyStore } from "./sharedCopyStore";
import { homeShareHost } from "./shareHost";

const READ_EVERY_MS = 60 * 60 * 1000;

type HostParts = Omit<Parameters<typeof homeShareHost>[0], "isTaskKey" | "now">;

/**
 * What sharing reads of the home, with which listing each of the captain's
 * items is linked to and which copy is ahead (docs/listing-share.md, "Linked
 * copies"), told of each share sent and known to each share drafted. The
 * public list is held by the plugins, which start later, so a read before
 * `start` has none yet.
 */
export function homeSharedCopies({
  db,
  tasks,
  personal,
  ticker,
  ...parts
}: HostParts & {
  db: ConstructorParameters<typeof SharedCopyStore>[0];
  githubGateway: Pick<GithubGatewayService, "shareSent" | "bringIn">;
  tasks: SharedCopiesParts["tasks"] & Pick<TaskService, "byKey">;
  personal: Pick<PersonalExtensions, "changeOwn">;
  ticker: Pick<Ticker, "now" | "register">;
}): {
  shareHost: ShareHost;
  sharedCopies: SharedCopies;
  start: (listings: Pick<SharedCopiesParts, "held" | "facts">) => void;
} {
  const { paths, githubGateway } = parts;
  const shareHost = homeShareHost({
    ...parts,
    isTaskKey: (words) => tasks.byKey(words) !== undefined,
    now: ticker.now,
  });
  let listed: Pick<SharedCopiesParts, "held" | "facts"> = {
    held: async () => null,
    facts: async () => ({ adds: null, of: () => ({}) }),
  };
  const sharedCopies = new SharedCopies({
    store: new SharedCopyStore(db),
    workspaceDir: paths.personalWorkspaceDir,
    scratchDir: paths.personalCacheDir,
    items: shareHost.items,
    login: shareHost.login,
    github: shareHost.github,
    held: () => listed.held(),
    facts: () => listed.facts(),
    tasks,
    changeOwn: ({ kind, id }, write) =>
      personal.changeOwn(kind === "panel" ? id : undefined, write),
    now: ticker.now,
  });
  githubGateway.shareSent = (share, at) => sharedCopies.sent(share, at);
  githubGateway.bringIn = (bring, published) => sharedCopies.bringIn(bring, published);
  shareHost.copies = sharedCopies;
  shareHost.listed = () => listed.held();
  const read = () =>
    sharedCopies
      .refreshDaily()
      .catch((error: unknown) => console.warn("[infinitary] shared copies were not read:", error));
  return {
    shareHost,
    sharedCopies,
    start: (listings) => {
      listed = listings;
      void sharedCopies
        .fill()
        .catch((error: unknown) =>
          console.warn("[infinitary] shared copies were not linked:", error),
        )
        .then(read);
      // Hourly, so a computer that slept reads within the hour; each shared copy is asked about once a day.
      ticker.register("shared-copies", READ_EVERY_MS, read);
    },
  };
}
