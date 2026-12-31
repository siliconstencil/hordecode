import { Effect, Schema } from "effect";
import { Ripgrep } from "@opencode-ai/core/ripgrep";
import { Flag } from "@opencode-ai/core/flag/flag";
import { Agent } from "@/agent/agent";
import { Session } from "@/session/session";
import { Skill } from "@/skill";
import { searchSkills } from "@/skill/search";
import { renderSkillContent } from "./skill-content";
import * as Tool from "./tool";
import { skillSearchGated } from "@/session/skill-search-gate";

const Parameters = Schema.Struct({
  query: Schema.String,
});

type Metadata = { status: "no_match" | "matched"; loadedSkillID: string | null };

export const SkillSearchTool = Tool.define<typeof Parameters, Metadata, Skill.Service | Ripgrep.Service | Agent.Service | Session.Service>(
  "skill_search",
  Effect.gen(function* () {
    const skill = yield* Skill.Service;
    const rg = yield* Ripgrep.Service;
    const agents = yield* Agent.Service;
    const sessions = yield* Session.Service;
    return {
      description: [
        "Search the available skills using exact ID/name/alias matching and BM25 relevance.",
        skillSearchGated()
          ? "Call this tool only when no listed skill description covers the task, or the user asks for a skill; at most once per turn."
          : "On the user's first query, call this tool when the task might benefit from a specialized workflow.",
        "Include: action, input, desired output, and audience. Omit dimensions the user did not provide.",
        "An exact high-confidence match is loaded automatically; uncertain matches are returned for you to assess.",
      ].join("\n"),
      parameters: Parameters,
      execute: (params: { query: string }, ctx: Tool.Context): Effect.Effect<Tool.ExecuteResult<Metadata>> =>
        Effect.gen(function* () {
          // Gated skill search (default on): one search per user turn (skillroute-r R2/R5).
          if (skillSearchGated() && searchedThisTurn(ctx.messages, ctx.callID)) {
            return {
              title: "Skill search already ran this turn",
              output: JSON.stringify(
                { status: "no_match", results: [], loaded_skill_id: null, note: "skill_search already ran this turn; continue without searching again" },
                null,
                2,
              ),
              metadata: { status: "no_match", loadedSkillID: null } as const,
            };
          }
          const agent = yield* agents.get(ctx.agent);
          // Hordecode: the same rules the skill catalog is filtered by (session/prompt.ts, MiMo 0.1.12
          // session/prompt.ts:923-927); MiMo 0.1.12 tool/skill-search.ts passes the agent alone.
          const session = yield* sessions.get(ctx.sessionID);
          const scoped = { ...agent, permission: [...Agent.runtimePermission(agent, session.permission)] };
          // Fork delta: MiMo 0.1.16 packages/cli/src/skill/index.ts:47-52 states the
          // model never sees a flagged skill and gets no skill_search hit, so this
          // search resolves through modelInvocable, not available.
          // Nothing found: look again on disk, a skill may have been written during this turn (MiMo 0.1.18 tool/skill-search.ts:41).
          const lookup = () =>
            Effect.map(skill.modelInvocable(scoped), (available) => ({ available, results: searchSkills(params.query, available) }));
          const first = yield* lookup();
          const { available, results } =
            first.results.length > 0 ? first : yield* skill.refresh().pipe(Effect.andThen(lookup()));
          if (results.length === 0) {
            return {
              title: "No matching skill",
              output: JSON.stringify(
                { status: "no_match", results: [], loaded_skill_id: null },
                null,
                2,
              ),
              metadata: { status: "no_match", loadedSkillID: null } as const,
            };
          }
          const loaded =
            results[0].score >= Flag.HORDECODE_SKILL_SEARCH_AUTO_LOAD_THRESHOLD
              ? available.find((item) => item.name === results[0].skill_id)
              : undefined;
          const payload = {
            status: "matched",
            results,
            loaded_skill_id: loaded?.name ?? null,
          };
          if (!loaded) {
            return {
              title: `Found ${results.length} skill${results.length === 1 ? "" : "s"}`,
              output: JSON.stringify(payload, null, 2),
              metadata: { status: "matched", loadedSkillID: null } as const,
            };
          }
          yield* ctx.ask({
            permission: "skill",
            patterns: [loaded.name],
            always: [loaded.name],
            metadata: {},
          });
          const rendered = yield* renderSkillContent(loaded, rg, ctx.abort);
          return {
            title: `Loaded skill: ${loaded.name}`,
            output: [JSON.stringify(payload, null, 2), "", rendered.output].join("\n"),
            metadata: { status: "matched", loadedSkillID: loaded.name } as const,
          };
        }).pipe(Effect.orDie),
    };
  }),
);

// True when a skill_search call other than `callID` already appears after the latest real user message.
export function searchedThisTurn(
  messages: readonly { info: { role: string }; parts: readonly { type: string; synthetic?: boolean; tool?: string; callID?: string }[] }[],
  callID?: string,
): boolean {
  const start = messages.findLastIndex(
    (message) => message.info.role === "user" && message.parts.some((part) => part.type === "text" && !part.synthetic),
  );
  return messages
    .slice(start + 1)
    .some((message) =>
      message.parts.some((part) => part.type === "tool" && part.tool === "skill_search" && part.callID !== callID),
    );
}
