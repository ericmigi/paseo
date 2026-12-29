import { expect, test } from "vitest";
import { nextTestDatabasePath } from "../../test-utils/test-database-path.js";
import { createStoredAgentTimeline } from "../timeline/index.js";
import { openTestTimelineDatabase } from "../timeline/testing.js";
import { readChatExcerpts, searchAgentHistory } from "./history-search.js";

test("finds chats by user and streamed assistant text, the best message per chat", async () => {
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

test("matches words in any order and form, best match first", async () => {
  const databasePath = nextTestDatabasePath();
  const timeline = createStoredAgentTimeline(openTestTimelineDatabase(databasePath));
  const say = async (agentId: string, ...texts: string[]) => {
    await timeline.create({ agentId }, { epoch: "e" });
    await timeline.append(
      { agentId },
      texts.map((text, index) => ({
        item: { type: "user_message" as const, text, messageId: `${agentId}-${index}` },
      })),
    );
  };
  await say("phrase", "please delete data now");
  await say("one-message", "is there a skill for deleting people's data?");
  await say("spread", "the data export", "then the deletion");
  await say("half", "delete the branch");
  await say("inside-word", "undeleted metadata");
  await say("titled", "hello");
  await say("chinese", "请删除数据");

  const search = (query: string) =>
    searchAgentHistory({
      databasePath,
      query,
      chats: { titled: { title: "Data deletion", activityAt: "2999-01-01T00:00:00Z" } },
    });
  const matches = await search("delete data");
  expect(matches.map(({ agentId, rank }) => [agentId, rank]).sort()).toEqual([
    ["one-message", 1],
    ["phrase", 0],
    ["spread", 2],
    ["titled", 0],
  ]);
  expect(matches.map(({ rank }) => rank)).toEqual([0, 0, 1, 2]);
  // A title match without a matching message sorts by the chat's activity.
  expect(matches[0]).toMatchObject({ agentId: "titled", timestamp: "2999-01-01T00:00:00Z" });
  // One word is held to word starts too.
  expect((await search("data")).map((match) => match.agentId)).not.toContain("inside-word");
  expect(matches.find((match) => match.agentId === "one-message")?.snippet).toBe(
    "is there a skill for deleting people's data?",
  );
  expect((await search("删除")).map((match) => match.agentId)).toEqual(["chinese"]);
  // Regex characters are literal.
  expect(await search("data (delete")).toEqual([]);
});

test("excerpts keep each chat's first and last requests", async () => {
  const databasePath = nextTestDatabasePath();
  const timeline = createStoredAgentTimeline(openTestTimelineDatabase(databasePath));
  await timeline.create({ agentId: "a" }, { epoch: "e" });
  await timeline.append(
    { agentId: "a" },
    [1, 2, 3, 4, 5, 6].map((n) => ({
      item: { type: "user_message" as const, text: `ask\n ${n}`, messageId: `m${n}` },
    })),
  );
  expect(await readChatExcerpts({ databasePath, agentIds: ["a"] })).toEqual([
    { agentId: "a", prompts: ["ask 1", "ask 2", "ask 3", "ask 5", "ask 6"] },
  ]);
  expect(await readChatExcerpts({ databasePath, agentIds: ["b"] })).toEqual([]);
});
