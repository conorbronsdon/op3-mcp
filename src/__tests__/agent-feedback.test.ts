import { afterEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { OP3Client } from "../client.js";
import { createServer } from "../server.js";
import { CALLS_FILE, enableAgentFeedback, FEEDBACK_FILE, FeedbackLog } from "../agent-feedback.js";

const DEFAULT_TOOLS = [
  "op3_get_show",
  "op3_show_downloads",
  "op3_episode_downloads",
  "op3_top_apps",
  "op3_top_countries",
  "op3_downloads_timeseries",
];

const dirs: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function tempDir() { const d = mkdtempSync(join(tmpdir(), "example-feedback-")); dirs.push(d); return join(d, "feedback"); }

/** Stub fetch with a fixed OP3 download-count body and record every requested URL. */
function stubFetch() {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
    urls.push(String(url));
    return new Response(JSON.stringify({
      asof: "2026-06-10",
      showDownloadCounts: { fedcba9876543210fedcba9876543210: { monthlyDownloads: 100, weeklyAvgDownloads: 25, numWeeks: 4, weeklyDownloads: [20, 25, 25, 30] } },
    }), { status: 200 });
  }));
  return urls;
}

async function connected(feedbackDirectory?: string, extra?: (server: ReturnType<typeof createServer>) => void) {
  const log = feedbackDirectory ? new FeedbackLog(feedbackDirectory) : undefined;
  const server = createServer(new OP3Client("example-token"),
    log ? { beforeRegistration: s => enableAgentFeedback(s, log) } : {});
  extra?.(server);
  const client = new Client({ name: "example-feedback-test", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
const lines = (path: string) => readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const ok = (text = "ok") => ({ content: [{ type: "text" as const, text }] });
const isExtra = (value: unknown) => typeof value === "object" && value !== null && "signal" in value;

describe("agent feedback is opt-in", () => {
  it("leaves the default catalog without intent or send_feedback", async () => {
    const c = await connected();
    try {
      const { tools } = await c.client.listTools();
      expect(tools.map(t => t.name)).toEqual(DEFAULT_TOOLS);
      expect(tools.filter(t => "intent" in ((t.inputSchema.properties ?? {}) as object))).toEqual([]);
    } finally { await c.close(); }
  });
});

describe("agent feedback when enabled", () => {
  it("adds an optional intent to every tool and registers send_feedback", async () => {
    const c = await connected(tempDir());
    try {
      const { tools } = await c.client.listTools();
      expect(tools.map(t => t.name)).toEqual(["send_feedback", ...DEFAULT_TOOLS]); // Registered first, before createServer adds the rest.
      const feedback = tools.find(t => t.name === "send_feedback")!;
      expect(feedback.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
      expect((feedback.inputSchema.properties as any).intent.description).toMatch(/^Ignored/);
      expect(feedback.inputSchema.required).toEqual(["message"]);
      for (const tool of tools.filter(t => t.name !== "send_feedback")) {
        expect(tool.inputSchema.properties, tool.name).toHaveProperty("intent");
        expect((tool.inputSchema.properties as any).intent.type, tool.name).toBe("string");
        expect(tool.inputSchema.required ?? [], tool.name).not.toContain("intent");
      }
    } finally { await c.close(); }
  });

  it("runs a real tool identically with intent and logs no arguments", async () => {
    const plainUrls = stubFetch();
    const off = await connected();
    let plain: unknown;
    try { plain = await off.client.callTool({ name: "op3_show_downloads", arguments: { show_uuid: "fedcba9876543210fedcba9876543210" } }); }
    finally { await off.close(); }
    vi.unstubAllGlobals();

    const dir = tempDir();
    const intentUrls = stubFetch();
    const c = await connected(dir);
    try {
      const result = await c.client.callTool({ name: "op3_show_downloads", arguments: { show_uuid: "fedcba9876543210fedcba9876543210", intent: "compare monthly downloads" } });
      expect(result).toEqual(plain);
      expect(intentUrls).toEqual(plainUrls);
      expect(intentUrls.join(" ")).not.toContain("intent");
      expect(JSON.stringify(result)).not.toContain("compare monthly downloads");
      const [call] = lines(join(dir, CALLS_FILE));
      expect(call).toMatchObject({ tool: "op3_show_downloads", intent: "compare monthly downloads", outcome: "ok" });
      expect(JSON.stringify(call)).not.toContain("fedcba9876543210fedcba9876543210");
      expect(Object.keys(call).sort()).toEqual(["intent", "ms", "outcome", "tool", "ts"]);
    } finally { await c.close(); }
  });

  it("never passes intent to a handler, with or without an input schema", async () => {
    const seen: unknown[] = [];
    const c = await connected(tempDir(), server => {
      // server.tool() accepts only raw shapes, so object and union schemas go through registerTool.
      server.registerTool("example_probe", { inputSchema: z.object({ value: z.number() }).strict() },
        async (args: unknown) => { seen.push(args); return ok(); });
      // Not a ZodObject, and lets unknown keys through: the wrapper cannot extend it but still strips.
      server.registerTool("example_union", { inputSchema: z.union([z.object({ value: z.number() }).passthrough(), z.object({ other: z.string() })]) },
        async (args: unknown) => { seen.push(args); return ok(); });
      server.registerTool("example_bare", {}, async (extra: unknown) => { seen.push(isExtra(extra) ? "extra" : extra); return ok(); });
      server.tool("example_tool_shape", { value: z.number() }, async (args: unknown) => { seen.push(args); return ok(); });
      server.tool("example_tool_bare", async (extra: unknown) => { seen.push(isExtra(extra) ? "extra" : extra); return ok(); });
    });
    try {
      await c.client.callTool({ name: "example_probe", arguments: { value: 1, intent: "check" } });
      await c.client.callTool({ name: "example_union", arguments: { value: 2, intent: "check" } });
      await c.client.callTool({ name: "example_bare", arguments: { intent: "check" } });
      await c.client.callTool({ name: "example_tool_shape", arguments: { value: 3, intent: "check" } });
      await c.client.callTool({ name: "example_tool_bare", arguments: { intent: "check" } });
      expect(seen).toEqual([{ value: 1 }, { value: 2 }, "extra", { value: 3 }, "extra"]);
    } finally { await c.close(); }
  });

  it("handles every server.tool() overload", async () => {
    const seen: Record<string, unknown[]> = {};
    const record = (name: string) => async (...args: unknown[]) => {
      seen[name] = args.map(a => isExtra(a) ? "extra" : a);
      return ok();
    };
    const annotations = { title: "Example", readOnlyHint: true };
    const shape = { value: z.number() };
    const c = await connected(tempDir(), server => {
      server.tool("ov_cb", record("ov_cb"));
      server.tool("ov_desc_cb", "Example description.", record("ov_desc_cb"));
      server.tool("ov_ann_cb", annotations, record("ov_ann_cb"));
      server.tool("ov_empty_cb", {}, record("ov_empty_cb"));
      server.tool("ov_shape_cb", shape, record("ov_shape_cb"));
      server.tool("ov_desc_shape_cb", "Example description.", shape, record("ov_desc_shape_cb"));
      server.tool("ov_desc_ann_cb", "Example description.", annotations, record("ov_desc_ann_cb"));
      server.tool("ov_shape_ann_cb", shape, annotations, record("ov_shape_ann_cb"));
      server.tool("ov_desc_shape_ann_cb", "Example description.", shape, annotations, record("ov_desc_shape_ann_cb"));
    });
    try {
      const { tools } = await c.client.listTools();
      const byName = Object.fromEntries(tools.map(t => [t.name, t]));
      const withShape = ["ov_shape_cb", "ov_desc_shape_cb", "ov_shape_ann_cb", "ov_desc_shape_ann_cb"];
      const bare = ["ov_cb", "ov_desc_cb", "ov_ann_cb", "ov_desc_ann_cb"];
      for (const name of [...withShape, ...bare, "ov_empty_cb"]) {
        expect(byName[name]?.inputSchema.properties, name).toHaveProperty("intent");
        if (name.includes("desc")) expect(byName[name].description, name).toBe("Example description.");
        if (name.includes("ann")) expect(byName[name].annotations, name).toMatchObject(annotations);
      }
      for (const name of withShape) {
        expect(byName[name].inputSchema.required, name).toEqual(["value"]);
        await c.client.callTool({ name, arguments: { value: 5, intent: "check" } });
        expect(seen[name], name).toEqual([{ value: 5 }, "extra"]);
      }
      for (const name of bare) {
        await c.client.callTool({ name, arguments: { intent: "check" } });
        expect(seen[name], name).toEqual(["extra"]);
        await c.client.callTool({ name });
        expect(seen[name], `${name} without arguments`).toEqual(["extra"]);
      }
      // The SDK reads an empty object as an empty schema, so this handler always got (args, extra).
      await c.client.callTool({ name: "ov_empty_cb", arguments: { intent: "check" } });
      expect(seen.ov_empty_cb).toEqual([{}, "extra"]);
    } finally { await c.close(); }
  });

  it("leaves a misused server.tool() call failing as it does without the flag", async () => {
    for (const dir of [undefined, tempDir()]) {
      const errors: string[] = [];
      const c = await connected(dir, server => {
        try { (server.tool as any)("example_misuse", z.object({ value: z.number() }), async () => ok()); }
        catch (error) { errors.push(String(error)); }
      });
      try {
        expect(errors, dir ? "flag on" : "flag off").toHaveLength(1);
        expect(errors[0]).toContain("unrecognized object");
        expect((await c.client.listTools()).tools.map(t => t.name)).not.toContain("example_misuse");
      } finally { await c.close(); }
    }
  });

  it.skipIf(process.platform === "win32")("refuses to write through a symlinked directory or file", async () => {
    for (const linkFile of [false, true]) {
      const dir = tempDir();
      const target = mkdtempSync(join(tmpdir(), "example-target-")); dirs.push(target);
      if (linkFile) {
        mkdirSync(dir, { mode: 0o700 });
        writeFileSync(join(target, "elsewhere.jsonl"), "", { mode: 0o600 });
        symlinkSync(join(target, "elsewhere.jsonl"), join(dir, FEEDBACK_FILE));
      } else {
        symlinkSync(target, dir);
      }
      const c = await connected(dir);
      try {
        const result = await c.client.callTool({ name: "send_feedback", arguments: { message: "Expected <show>; got an error." } });
        expect(result.isError, linkFile ? "file link" : "dir link").toBe(true);
        expect(result.structuredContent).toEqual({ recorded: false });
        if (linkFile) expect(readFileSync(join(target, "elsewhere.jsonl"), "utf8")).toBe("");
        else expect(existsSync(join(target, FEEDBACK_FILE))).toBe(false);
      } finally { await c.close(); }
    }
  });

  it("records feedback in an owner-only local file and reads it back", async () => {
    const dir = tempDir();
    const c = await connected(dir);
    try {
      const result = await c.client.callTool({ name: "send_feedback", arguments: {
        message: "Expected <show> download totals; got an empty result. Worked around by passing the UUID in lowercase.",
        tool_name: "op3_show_downloads", category: "confusing_output", severity: "worked_around" } });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({ recorded: true });
      expect(JSON.stringify(result)).not.toContain(dir);
      const [report] = lines(join(dir, FEEDBACK_FILE));
      expect(report).toMatchObject({ tool_name: "op3_show_downloads", category: "confusing_output", severity: "worked_around" });
      if (process.platform !== "win32") {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, FEEDBACK_FILE)).mode & 0o777).toBe(0o600);
      }
      expect(new FeedbackLog(dir).read(FEEDBACK_FILE, 50)).toMatchObject([{ category: "confusing_output" }]);
    } finally { await c.close(); }
  });

  it("never fails a call because of its intent, and truncates what it logs", async () => {
    const dir = tempDir();
    stubFetch();
    const c = await connected(dir);
    try {
      for (const intent of ["", "   ", null, 123, { goal: "x" }, "y".repeat(5000)]) {
        const result = await c.client.callTool({ name: "op3_show_downloads", arguments: { show_uuid: "fedcba9876543210fedcba9876543210", intent } });
        expect(result.isError, JSON.stringify(intent).slice(0, 20)).not.toBe(true);
      }
      const calls = lines(join(dir, CALLS_FILE));
      expect(calls).toHaveLength(6);
      expect(calls.slice(0, 5).every(call => !("intent" in call))).toBe(true);
      expect(calls[5].intent).toBe("y".repeat(200));
    } finally { await c.close(); }
  });

  it("skips a corrupt line instead of hiding every record", async () => {
    const dir = tempDir();
    const log = new FeedbackLog(dir);
    log.append(FEEDBACK_FILE, { message: "first" });
    appendFileSync(join(dir, FEEDBACK_FILE), "{\"truncated\n");
    log.append(FEEDBACK_FILE, { message: "second" });
    expect(log.read(FEEDBACK_FILE, 10).map((r: any) => r.message)).toEqual(["first", "second"]);
    expect(log.read(FEEDBACK_FILE, 2).map((r: any) => r.message)).toEqual(["first", "second"]);
  });

  it("rejects empty or oversized reports before writing", async () => {
    const dir = tempDir();
    const c = await connected(dir);
    try {
      for (const message of ["", "   ", "x".repeat(2001)]) {
        const result = await c.client.callTool({ name: "send_feedback", arguments: { message } });
        expect(result.isError).toBe(true);
      }
      expect(new FeedbackLog(dir).read(FEEDBACK_FILE, 10)).toEqual([]);
    } finally { await c.close(); }
  });

  it("logs tool_error and error outcomes, and nothing for rejected calls or send_feedback", async () => {
    const dir = tempDir();
    stubFetch();
    const c = await connected(dir);
    const show_uuid = "0123456789abcdef0123456789abcdef";
    try {
      // The stub answers for another show, so the tool returns isError itself.
      const wrongShow = await c.client.callTool({ name: "op3_show_downloads", arguments: { show_uuid } });
      expect(wrongShow.isError).toBe(true);
      vi.stubGlobal("fetch", vi.fn(async () => new Response("unauthorized", { status: 401 })));
      const thrown = await c.client.callTool({ name: "op3_top_apps", arguments: { show_uuid } });
      expect(thrown.isError).toBe(true);
      const rejected = await c.client.callTool({ name: "op3_top_apps", arguments: { show_uuid: "not-a-uuid" } });
      expect(rejected.isError).toBe(true);
      const report = await c.client.callTool({ name: "send_feedback", arguments: { message: "Expected <show>; got an error." } });
      expect(report.structuredContent).toEqual({ recorded: true });

      const calls = lines(join(dir, CALLS_FILE));
      expect(calls.map(call => [call.tool, call.outcome])).toEqual([["op3_show_downloads", "tool_error"], ["op3_top_apps", "error"]]);
    } finally { await c.close(); }
  });

  it("stops writing full files: send_feedback errors, other tools still work", async () => {
    const dir = tempDir();
    const log = new FeedbackLog(dir);
    const full = 5 * 1024 * 1024;
    for (const name of [FEEDBACK_FILE, CALLS_FILE]) {
      // Create through the log so the permission checks pass and only the size can refuse.
      expect(log.append(name, { message: "first" }), name).toBe(true);
      truncateSync(join(dir, name), full);
    }
    stubFetch();
    const c = await connected(dir);
    try {
      const report = await c.client.callTool({ name: "send_feedback", arguments: { message: "Expected <show>; got an error." } });
      expect(report.isError).toBe(true);
      expect(report.structuredContent).toEqual({ recorded: false });
      const result = await c.client.callTool({ name: "op3_show_downloads", arguments: { show_uuid: "fedcba9876543210fedcba9876543210" } });
      expect(result.isError).not.toBe(true);
      expect((result.content as { text: string }[])[0].text).toContain("\"monthlyDownloads\": 100");
      for (const name of [FEEDBACK_FILE, CALLS_FILE]) expect(statSync(join(dir, name)).size, name).toBe(full);
    } finally { await c.close(); }
  });
});
