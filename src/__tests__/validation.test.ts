import { describe, it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../server.js";
import { OP3Client } from "../client.js";

/**
 * Exercise input validation the way an MCP client sees it: a real
 * `tools/call` over an in-memory transport, so the assertions cover the
 * error text the SDK returns, not the zod internals.
 */
async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const server = createServer(new OP3Client("tok"));
  const client = new Client({ name: "test", version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function errorText(result: Awaited<ReturnType<Client["callTool"]>>): string {
  const content = result.content as { type: string; text: string }[];
  return content.map((c) => c.text).join("\n");
}

const UUID = "a18389b8a52d4112a782b32f40f73df6";

let fetchSpy: ReturnType<typeof vi.fn>;

function stubFetch(body: unknown = { showDownloadCounts: {} }) {
  fetchSpy = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("show_uuid validation", () => {
  it.each([
    ["a feed URL", "https://feeds.example.com/show.xml"],
    ["a 31-char hex string", UUID.slice(1)],
    ["a 33-char hex string", `${UUID}0`],
    ["non-hex characters", "z18389b8a52d4112a782b32f40f73df6"],
    ["a dashed podcast:guid", "3b69fa45-1f57-5aaf-a7fd-d80ee934e01c"],
    ["an empty string", ""],
  ])("rejects %s with a message naming the fix, and calls nothing", async (_label, value) => {
    stubFetch();
    const result = await withClient((c) =>
      c.callTool({ name: "op3_show_downloads", arguments: { show_uuid: value } }),
    );
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toContain("show_uuid must be an OP3 show UUID: 32 hex characters");
    expect(text).toContain("op3_get_show");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts an uppercase UUID with surrounding whitespace and sends it trimmed and lowercased", async () => {
    stubFetch({
      showDownloadCounts: { [UUID]: { monthlyDownloads: 95027, numWeeks: 4 } },
    });
    const result = await withClient((c) =>
      c.callTool({
        name: "op3_show_downloads",
        arguments: { show_uuid: `  ${UUID.toUpperCase()} ` },
      }),
    );
    expect(result.isError).not.toBe(true);
    const out = JSON.parse(errorText(result));
    expect(out.monthlyDownloads).toBe(95027);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const sent = new URL(fetchSpy.mock.calls[0][0] as string);
    // OP3 rejects uppercase show UUIDs with HTTP 400, so case must be normalized.
    expect(sent.searchParams.get("showUuid")).toBe(UUID);
  });

  it("applies to every tool that takes show_uuid", async () => {
    stubFetch();
    const tools = [
      "op3_show_downloads",
      "op3_episode_downloads",
      "op3_top_apps",
      "op3_top_countries",
      "op3_downloads_timeseries",
    ];
    const texts = await withClient((c) =>
      Promise.all(
        tools.map(async (name) => {
          const r = await c.callTool({ name, arguments: { show_uuid: "not-a-uuid" } });
          expect(r.isError, name).toBe(true);
          return errorText(r);
        }),
      ),
    );
    for (const text of texts) expect(text).toContain("32 hex characters");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("numeric argument validation", () => {
  it.each([
    ["op3_episode_downloads", "limit", 0, "limit must be at least 1."],
    ["op3_episode_downloads", "limit", -5, "limit must be at least 1."],
    ["op3_top_apps", "limit", 2.5, "limit must be a whole number."],
    ["op3_top_countries", "max_records", 0, "max_records must be at least 1."],
    ["op3_top_countries", "window_days", 1.5, "window_days must be a whole number."],
    ["op3_downloads_timeseries", "limit", 0, "limit must be at least 1."],
  ])("%s rejects %s=%s", async (tool, arg, value, message) => {
    stubFetch();
    const result = await withClient((c) =>
      c.callTool({ name: tool, arguments: { show_uuid: UUID, [arg]: value } }),
    );
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain(message);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("op3_get_show rejects episode_limit=0 and an empty identifier", async () => {
    stubFetch();
    const [badLimit, emptyId] = await withClient((c) =>
      Promise.all([
        c.callTool({
          name: "op3_get_show",
          arguments: { identifier: UUID, include_episodes: true, episode_limit: 0 },
        }),
        c.callTool({ name: "op3_get_show", arguments: { identifier: "   " } }),
      ]),
    );
    expect(errorText(badLimit)).toContain("episode_limit must be at least 1.");
    expect(errorText(emptyId)).toContain("identifier must not be empty.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lowercases the UUID in the raw-records path segment too", async () => {
    stubFetch({ rows: [] });
    await withClient((c) =>
      c.callTool({
        name: "op3_downloads_timeseries",
        arguments: { show_uuid: UUID.toUpperCase() },
      }),
    );
    const sent = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(sent.pathname).toBe(`/api/1/downloads/show/${UUID}`);
  });

  it("still clamps a timeseries limit above the documented cap to 200", async () => {
    stubFetch({ rows: [] });
    const result = await withClient((c) =>
      c.callTool({
        name: "op3_downloads_timeseries",
        arguments: { show_uuid: UUID, limit: 5000 },
      }),
    );
    expect(result.isError).not.toBe(true);
    const sent = new URL(fetchSpy.mock.calls[0][0] as string);
    expect(sent.searchParams.get("limit")).toBe("200");
  });
});

describe("advertised input schemas", () => {
  it("publish the UUID pattern and integer minimums to clients", async () => {
    const { tools } = await withClient((c) => c.listTools());
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.inputSchema as any]));
    expect(byName.op3_top_apps.properties.show_uuid.pattern).toBe("^[0-9a-fA-F]{32}$");
    expect(byName.op3_top_apps.properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      default: 10,
    });
    expect(byName.op3_downloads_timeseries.properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      default: 20,
    });
    expect(byName.op3_get_show.required).toEqual(["identifier"]);
    expect(byName.op3_top_countries.required).toEqual(["show_uuid"]);
  });
});

describe("op3_show_downloads response key matching (over tools/call)", () => {
  it("returns isError naming the requested UUID when OP3 keys a different show", async () => {
    stubFetch({
      showDownloadCounts: {
        fedcba9876543210fedcba9876543210: { monthlyDownloads: 777, numWeeks: 4 },
      },
    });
    const result = await withClient((c) =>
      c.callTool({ name: "op3_show_downloads", arguments: { show_uuid: UUID } }),
    );
    expect(result.isError).toBe(true);
    const text = errorText(result);
    expect(text).toBe(
      `OP3 returned download counts for a different show (fedcba9876543210fedcba9876543210), not the requested show ${UUID}. Not reporting them. Check the UUID with op3_get_show.`,
    );
    expect(text).not.toContain("777");
  });

  it.each([
    ["a number", 0],
    ["a positive number", 42],
    ["null", null],
    ["a string", "unavailable"],
    ["an array", [1, 2]],
  ])("treats the matched show's entry as %s as no counts", async (_label, value) => {
    stubFetch({ asof: "2026-12-16", showDownloadCounts: { [UUID]: value } });
    const result = await withClient((c) =>
      c.callTool({ name: "op3_show_downloads", arguments: { show_uuid: UUID } }),
    );
    expect(result.isError).not.toBe(true);
    const out = JSON.parse(errorText(result));
    expect(out).toEqual({
      showUuid: UUID,
      note: "OP3 returned no download counts for this show. It may have no data yet, or the UUID may be wrong.",
    });
  });

  it.each([
    ["a non-empty array", [1, 2]],
    ["a string", "unavailable"],
    ["null", null],
  ])("treats showDownloadCounts as %s as no counts, not a wrong-show error", async (_label, value) => {
    stubFetch({ asof: "2026-12-16", showDownloadCounts: value });
    const result = await withClient((c) =>
      c.callTool({ name: "op3_show_downloads", arguments: { show_uuid: UUID } }),
    );
    expect(result.isError).not.toBe(true);
    const out = JSON.parse(errorText(result));
    expect(out.showUuid).toBe(UUID);
    expect(out.note).toBe(
      "OP3 returned no download counts for this show. It may have no data yet, or the UUID may be wrong.",
    );
  });
});
