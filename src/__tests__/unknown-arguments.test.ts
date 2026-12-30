import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { enableAgentFeedback, FEEDBACK_FILE, FeedbackLog } from "../agent-feedback.js";
import { OP3Client } from "../client.js";
import { createServer } from "../server.js";

const UUID = "a18389b8a52d4112a782b32f40f73df6";

/** Valid arguments per tool. A new tool must be added here, or the catalog check fails. */
const VALID: Record<string, Record<string, unknown>> = {
  op3_get_show: { identifier: UUID },
  op3_show_downloads: { show_uuid: UUID },
  op3_episode_downloads: { show_uuid: UUID },
  op3_top_apps: { show_uuid: UUID },
  op3_top_countries: { show_uuid: UUID },
  op3_downloads_timeseries: { show_uuid: UUID },
};
const VALID_WITH_FEEDBACK = { ...VALID, send_feedback: { message: "example report" } };

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function connect(feedback: boolean) {
  const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  const root = mkdtempSync(join(tmpdir(), "example-strict-"));
  dirs.push(root);
  const log = new FeedbackLog(join(root, "feedback"));
  const server = createServer(
    new OP3Client("tok"),
    feedback ? { beforeRegistration: (s) => enableAgentFeedback(s, log) } : {},
  );
  const client = new Client({ name: "test", version: "0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { isError: Boolean(result.isError), text: (result.content as { text: string }[])[0].text };
  };
  return { client, call, fetchSpy, log };
}

describe.each([
  ["off", false, VALID],
  ["on", true, VALID_WITH_FEEDBACK],
])("unknown arguments with agent feedback %s", (_label, feedback, valid) => {
  it("covers every registered tool, and each advertises additionalProperties: false", async () => {
    const { client } = await connect(feedback);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(valid).sort());
    for (const tool of tools) expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
  });

  it.each(Object.entries(valid))("%s names the unknown argument, lists the valid ones, and does nothing", async (name, args) => {
    const { client, call, fetchSpy, log } = await connect(feedback);
    const { tools } = await client.listTools();
    const names = Object.keys(tools.find((t) => t.name === name)!.inputSchema.properties!);

    const { isError, text } = await call(name, { ...args, made_up: "x" });
    expect(isError).toBe(true);
    expect(text).toContain(`Unknown argument "made_up". Valid arguments: ${names.join(", ")}.`);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(log.read(FEEDBACK_FILE, 1)).toEqual([]);

    // The same call without it is accepted, so the rejection is about that argument.
    expect((await call(name, args)).text).not.toMatch(/validation error/i);
  });
});

describe("unknown arguments and intent", () => {
  it("names every unknown argument alongside other validation errors", async () => {
    const { call } = await connect(false);
    const { text } = await call("op3_top_apps", { show_uuid: "bad", episode: 1, country: "US" });
    expect(text).toContain('Unknown arguments "episode", "country". Valid arguments: show_uuid, limit.');
    expect(text).toContain("show_uuid must be an OP3 show UUID");
  });

  it("rejects intent when agent feedback is off, because no tool has it", async () => {
    const { call } = await connect(false);
    expect((await call("op3_top_apps", { show_uuid: UUID, intent: "x" })).text).toContain('Unknown argument "intent"');
  });

  it.each(Object.entries(VALID_WITH_FEEDBACK))("%s never fails on intent when agent feedback is on", async (name, args) => {
    const { call } = await connect(true);
    for (const intent of ["compare apps", "", null, 7, { a: 1 }, "y".repeat(5000)]) {
      expect((await call(name, { ...args, intent })).text).not.toMatch(/validation error/i);
    }
  });

  it("does not store an intent sent to send_feedback", async () => {
    const { call, log } = await connect(true);
    expect((await call("send_feedback", { message: "example report", intent: "x" })).isError).toBe(false);
    const [report] = log.read(FEEDBACK_FILE, 1) as Record<string, unknown>[];
    expect(report).toMatchObject({ message: "example report" });
    expect(report).not.toHaveProperty("intent");
  });
});
