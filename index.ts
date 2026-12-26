import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerAgent } from "./src/agent-tool.ts";
import { registerAskUserQuestion } from "./src/ask-user-question.ts";
import { rewriteSkillAlias } from "./src/input-aliases.ts";
import { registerLazyActivation } from "./src/lazy-activation.ts";
import { registerPlanMode } from "./src/plan-mode.ts";
import { registerSkillTool } from "./src/skill-tool.ts";
import { registerTodoWrite } from "./src/todo-write.ts";
import { registerWebFetch } from "./src/web-fetch.ts";
import { registerWebSearch } from "./src/web-search.ts";

export { MECHANICS } from "./src/mechanics.ts";

export default function claudeCompat(pi: ExtensionAPI): void {
  registerSkillTool(pi);
  registerAskUserQuestion(pi);
  registerAgent(pi);
  registerTodoWrite(pi);
  registerWebSearch(pi);
  registerWebFetch(pi);
  registerLazyActivation(pi);
  registerPlanMode(pi);

  pi.on("input", async (event) => {
    if (event.source === "extension") return;
    const rewritten = rewriteSkillAlias(event.text);
    if (!rewritten) return;
    return { action: "transform", text: rewritten };
  });
}
