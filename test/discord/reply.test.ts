import type { ResponseLike, RESTOptions, RESTPostAPIChannelMessageJSONBody } from "discord.js";
import { describe, expect, it } from "vitest";
import { postReply, splitMessage } from "../../src/discord/reply.js";

describe("splitMessage", () => {
  it("keeps short text whole", () => {
    expect(splitMessage("hello")).toEqual(["hello"]);
  });
  it("splits long text into chunks within the limit, on newlines when possible", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i} ${"x".repeat(40)}`).join("\n");
    const chunks = splitMessage(text, 2000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(2000);
    expect(chunks.join("\n")).toBe(text);
  });
});

describe("postReply", () => {
  const CHANNEL = "900000000000000002";
  const MESSAGE = "900000000000000003";
  const file = (name: string, text: string) => ({ name, data: new TextEncoder().encode(text) });

  /** Stands in for Discord: records each request and answers like the API, keeping at most `keep` files. */
  function fakeDiscord({ status = 200, keep = Infinity } = {}) {
    const posts: { payload: RESTPostAPIChannelMessageJSONBody; files: File[] }[] = [];
    const makeRequest: RESTOptions["makeRequest"] = async (_url, init) => {
      const form = init.body instanceof FormData ? init.body : undefined;
      const files = form ? [...form.values()].filter((v) => v instanceof File) : [];
      posts.push({ payload: JSON.parse((form ? form.get("payload_json") : init.body) as string) as RESTPostAPIChannelMessageJSONBody, files });
      const body = status === 200
        ? { id: String(posts.length), attachments: files.slice(0, keep).map((f) => ({ filename: f.name })) }
        : { code: 40005, message: "Request entity too large" };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }) as ResponseLike;
    };
    const reply = (text: string, files?: Parameters<typeof postReply>[4]) =>
      postReply("fake-token", CHANNEL, MESSAGE, text, files, { makeRequest });
    return { posts, reply };
  }

  it("posts text without files as before", async () => {
    const { posts, reply } = fakeDiscord();
    expect(await reply("hello")).toEqual(["1"]);
    expect(posts).toEqual([{
      payload: {
        content: "hello",
        allowed_mentions: { parse: [], replied_user: true },
        message_reference: { message_id: MESSAGE, channel_id: CHANNEL, fail_if_not_exists: false },
      },
      files: [],
    }]);
  });

  it("uploads files with the text", async () => {
    const { posts, reply } = fakeDiscord();
    await reply("see these", [file("a.txt", "one"), file("画像.png", "two")]);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.payload.content).toBe("see these");
    expect(posts[0]!.files.map((f) => f.name)).toEqual(["a.txt", "画像.png"]);
    expect(await Promise.all(posts[0]!.files.map((f) => f.text()))).toEqual(["one", "two"]);
  });

  it("posts files without text", async () => {
    const { posts, reply } = fakeDiscord();
    expect(await reply("", [file("a.txt", "one")])).toEqual(["1"]);
    expect(posts[0]!.payload).not.toHaveProperty("content");
    expect(posts[0]!.payload).toHaveProperty("message_reference");
    expect(posts[0]!.files).toHaveLength(1);
  });

  it("puts all files on the first message of a split reply", async () => {
    const { posts, reply } = fakeDiscord();
    expect(await reply("x".repeat(4500), [file("a.txt", "one"), file("b.txt", "two")])).toEqual(["1", "2", "3"]);
    expect(posts.map((p) => p.files.length)).toEqual([2, 0, 0]);
    expect(posts.map((p) => "message_reference" in p.payload)).toEqual([true, false, false]);
  });

  it("posts no further text if Discord refuses the files", async () => {
    const { posts, reply } = fakeDiscord({ status: 413 });
    await expect(reply("x".repeat(4500), [file("a.txt", "one")])).rejects.toThrow(/too large/);
    expect(posts).toHaveLength(1);
  });

  it("fails if Discord posted the message without all files", async () => {
    const { posts, reply } = fakeDiscord({ keep: 1 });
    await expect(reply("x".repeat(4500), [file("a.txt", "one"), file("b.txt", "two")])).rejects.toThrow("message 1 was posted with only 1 of 2 files");
    expect(posts).toHaveLength(1);
  });

  it("refuses a reply with neither text nor files", async () => {
    const { posts, reply } = fakeDiscord();
    await expect(reply(" \n")).rejects.toThrow("reply text is empty");
    expect(posts).toHaveLength(0);
  });
});
