import { expect, test } from "vitest";
import { nextTestDatabasePath } from "../../test-utils/test-database-path.js";
import { createStoredAgentTimeline } from "../timeline/index.js";
import { openTestTimelineDatabase } from "../timeline/testing.js";
import { searchAgentHistory } from "./history-search.js";

test("finds chats by user and streamed assistant text, newest match per chat", async () => {
  const databasePath = nextTestDatabasePath();
  const timeline = createStoredAgentTimeline(openTestTimelineDatabase(databasePath));
  const older = { agentId: "older" };
  const newer = { agentId: "newer" };
  const other = { agentId: "other" };
  for (const scope of [older, newer, other]) await timeline.create(scope, { epoch: "e" });

  await timeline.append(older, [
    { item: { type: "user_message", text: "Fix the Recent tab sort", messageId: "m1" } },
  ]);
  await timeline.append(newer, [
    { item: { type: "user_message", text: "unrelated question", messageId: "m2" } },
    // Streamed in chunks that split the word: the search must join them.
    { item: { type: "assistant_message", text: "The rec" } },
    { item: { type: "assistant_message", text: "ent TAB now sorts by activity." } },
  ]);
  await timeline.append(other, [
    { item: { type: "user_message", text: "100% done_now", messageId: "m3" } },
  ]);

  const matches = await searchAgentHistory({ databasePath, query: "recent tab" });
  expect(matches.map(({ agentId, role }) => [agentId, role]).sort()).toEqual([
    ["newer", "assistant"],
    ["older", "user"],
  ]);
  expect(matches.find((match) => match.agentId === "newer")?.snippet).toBe(
    "The recent TAB now sorts by activity.",
  );

  // LIKE wildcards in the query are literal.
  expect((await searchAgentHistory({ databasePath, query: "0%" })).map((m) => m.agentId)).toEqual([
    "other",
  ]);
  expect(await searchAgentHistory({ databasePath, query: "e_n" })).toEqual([
    expect.objectContaining({ agentId: "other" }),
  ]);
  expect(await searchAgentHistory({ databasePath, query: "   " })).toEqual([]);

  // Only the listed chats count, so unlisted ones cannot use up the limit.
  const listed = await searchAgentHistory({
    databasePath,
    query: "recent tab",
    limit: 1,
    agentIds: ["older"],
  });
  expect(listed.map((match) => match.agentId)).toEqual(["older"]);
});
