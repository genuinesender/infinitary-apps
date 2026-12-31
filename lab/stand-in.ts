// The stand-in model for the memory lab: this version's own journey stand-in, with one scripted crew.
// The first mate starts a task for "start work: NAME on claude|pi"; each crewmate runs the one command its NAME stands for.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore, seedMockModelCatalog } from "./accountFixtures";
import { claudeOwnFolderHome, signedInClaudeHome, writeMockClaudeClient } from "./mockClaudeClient";
import { mockProviderOverrideModelsJson } from "./mockModels";
import { CLAUDE_CREW_MODEL, type Scenario, startMockProvider } from "./mockProvider";
import { providerMessages } from "./providerRequest";
const OUT = process.env.LAB_DIR as string;
const HOME = process.env.HOME as string;
const SECONDS = process.env.WORK_SECONDS ?? "240";
const RATE = process.env.LEAK_RATE ?? "100";
const log = (line: string) => appendFileSync(`${OUT}/requests.log`, `${new Date().toISOString()} ${line}\n`);
const PI = "openrouter/~openai/gpt-luna-latest";
const work = (who: string) => {
  // A test run that starts a program in a session of its own and waits for it, under a time limit.
  if (who.startsWith("leak")) return `timeout 5 bash -c 'setsid python3 /opt/lab/leak.py ${RATE} ${OUT}/${who}.txt & wait'; echo "the timed command ended with $?"`;
  const mode = who.replace(/[0-9]+$/, "");
  return `ls notes-${who}.txt >> ${OUT}/${who}.found 2>/dev/null || echo none >> ${OUT}/${who}.found; echo "unsaved work of ${who}" > notes-${who}.txt; python3 /opt/lab/work.py ${mode} ${SECONDS} ${OUT}/${who}.txt`;
};
const scenario: Scenario = () => (request) => {
  const { body, isFirstmate, wantsStream, latestUserTail, hasToolResults, anthropicMessages } = request;
  if (isFirstmate) {
    log(`first mate: ${JSON.stringify(latestUserTail.slice(-600))}`);
    const ask = latestUserTail.match(/start work: (lab-[a-z0-9]+) on (claude|pi)/);
    if (!hasToolResults && ask)
      return { calls: [{ name: "spawn_crewmate", args: { title: ask[1], goal: `Do ${ask[1]}.`, user_words: ask[0], leave_merging_to_project: true, shape: { override_model_id: ask[2] === "claude" ? CLAUDE_CREW_MODEL : PI } } }] } as never;
    return undefined;
  }
  const who = body.match(/Do lab-([a-z0-9]+)\./)?.[1];
  if (!wantsStream || !who) return undefined;
  const messages = providerMessages(body);
  const last = messages.at(-1);
  log(`crew ${who} ${anthropicMessages ? "claude" : "pi"} (${messages.length}) after ${last?.role}: ${JSON.stringify((last?.text ?? "").slice(-700))}`);
  if (hasToolResults || messages.length > 2) return { text: `Step done: ${(last?.text ?? "").slice(-60)}` } as never;
  return { calls: [anthropicMessages ? { name: "Bash", args: { command: work(who), timeout: 600000 } } : { name: "bash", args: { command: work(who), background: true } }] } as never;
};
const provider = await startMockProvider({ scenarios: [scenario] });
const data = join(HOME, ".config/infinitary");
mkdirSync(data, { recursive: true, mode: 0o700 });
seedAccountStore(data, "anthropic-claude", "acct_claude_crew");
seedAccountStore(data, "openrouter", "acct_openrouter_crew");
seedAccountAuth(data, "openrouter", "acct_openrouter_crew", { openrouter: { type: "api_key", key: "sk-or-mock-key" } });
const account = (id: string, providerId: string, kind: string) => ({ id, providerId, kind, label: "Personal", enabled: true, createdAt: Date.parse("2026-08-01T00:00:00Z") });
seedAccountRegistry(data, [account("acct_openrouter_crew", "openrouter", "api_key"), account("acct_claude_crew", "anthropic-claude", "subscription_oauth")] as never);
claudeOwnFolderHome(data)(HOME);
signedInClaudeHome(HOME);
seedMockModelCatalog(data, mockProviderOverrideModelsJson(provider.port));
const client = writeMockClaudeClient(HOME, { version: "2.1.234", turns: { baseUrl: `http://127.0.0.1:${provider.port}`, client: "/opt/lab/claude" } });
writeFileSync(`${OUT}/claude-client`, client);
writeFileSync(`${OUT}/port`, String(provider.port));
log(`listening ${provider.port} client ${client}`);
process.on("uncaughtException", (e) => log(`uncaught ${e}`));
setInterval(() => {}, 1 << 30);
