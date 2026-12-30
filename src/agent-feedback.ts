import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { strictInput } from "./strict-input.js";

/**
 * Opt-in, stdio only: OP3_AGENT_FEEDBACK=1. Nothing here touches the network.
 * Ported from conorbronsdon/substack-mcp src/agent-feedback.ts (#234, #236).
 */
export const feedbackDir = () => join(homedir(), ".op3-mcp", "feedback");

const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_FILE = "feedback.jsonl";
export const CALLS_FILE = "calls.jsonl";

// Deliberately lenient: an empty or long intent must never fail the call it rides on.
export const intentField = z.string().optional().catch(undefined)
  .describe("Optional. A short phrase (up to 200 characters) naming the high-level goal of this call, not the user's words, names or content. Stored only in this server's local log; it never changes what the tool does.");
const cleanIntent = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : undefined;

export const feedbackInput = {
  message: z.string().trim().min(1).max(2000)
    .describe("What you expected, what happened, and any workaround. Use placeholders such as <show>, <episode> or <date range> instead of user content, names, IDs or feed URLs."),
  tool_name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).optional().describe("The tool the report is about, if any."),
  category: z.enum(["tool_error", "missing_capability", "confusing_output", "documentation", "other"]).default("other"),
  severity: z.enum(["blocked", "worked_around", "friction"]).default("friction"),
  // Unknown arguments are rejected, and an agent that adds `intent` to every call must not lose its report.
  intent: z.unknown().optional().describe("Ignored. Accepted only because every other tool takes it."),
};

/** Owner-only JSONL files under one private directory, each capped in size. */
export class FeedbackLog {
  constructor(readonly dir: string) {}

  private file(name: string, create: boolean): string | null {
    if (create) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!existsSync(this.dir)) return null;
    const dir = lstatSync(this.dir);
    if (!dir.isDirectory() || (process.platform !== "win32" && (dir.mode & 0o077))) throw new Error("Private directory required");
    const path = join(this.dir, name);
    if (!existsSync(path)) {
      if (!create) return null;
      closeSync(openSync(path, "wx", 0o600));
    }
    const file = lstatSync(path);
    if (!file.isFile() || (process.platform !== "win32" && (file.mode & 0o077))) throw new Error("Private file required");
    return path;
  }

  /** Returns false when the file is full; the caller decides whether that is an error. */
  append(name: string, record: object): boolean {
    const path = this.file(name, true)!;
    const line = JSON.stringify({ ts: new Date().toISOString(), ...record }) + "\n";
    if (lstatSync(path).size + Buffer.byteLength(line) > MAX_FILE_BYTES) return false;
    appendFileSync(path, line, { mode: 0o600 });
    return true;
  }

  read(name: string, limit: number): object[] {
    const path = this.file(name, false);
    if (!path) return [];
    // Skip a truncated or interleaved line instead of hiding every good record.
    return readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).slice(-limit);
  }
}

type Registrar = McpServer["registerTool"];
type Callback = (...args: any[]) => any;
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Mirrors the SDK's private isZodRawShapeCompat, which decides how server.tool() reads its arguments.
const isZodLike = (value: unknown) => isPlainObject(value) &&
  typeof (value as any).parse === "function" && typeof (value as any).safeParse === "function";
const isZodInstance = (value: object) => "_def" in value || "_zod" in value || isZodLike(value);
function isRawShape(value: unknown): value is Record<string, z.ZodTypeAny> {
  if (!isPlainObject(value) || isZodInstance(value)) return false;
  return Object.keys(value).length === 0 || Object.values(value).some(isZodLike);
}

function withIntent(schema: unknown): unknown {
  if (schema === undefined) return { intent: intentField };
  if (schema instanceof z.ZodObject) {
    try { return schema.extend({ intent: intentField }); } catch { return schema; } // Never block startup.
  }
  if (schema instanceof z.ZodType) return schema; // Not an object schema: leave it unchanged.
  return { ...(schema as Record<string, z.ZodTypeAny>), intent: intentField };
}

/**
 * Wrap tool registration before any tool is registered. Every object-shaped input schema gains an
 * optional `intent`, and `intent` is stripped from every tool's arguments before the handler runs, so it
 * never reaches an OP3 request or a result. Each call appends tool, intent, outcome and duration to
 * calls.jsonl: never arguments or results. Then registers send_feedback.
 *
 * This server registers with `registerTool`. The positional `server.tool(...)` API is wrapped too, so a
 * tool added that way is covered; they share one handler wrapper.
 */
export function enableAgentFeedback(server: McpServer, log: FeedbackLog): void {
  const register: Registrar = server.registerTool.bind(server);
  const tool = server.tool.bind(server) as (name: string, ...rest: unknown[]) => ReturnType<McpServer["tool"]>;

  // `injected` means the tool had no input schema and gained one: the SDK now calls (args, extra)
  // where it used to call (extra), so drop the args and forward exactly what it received before.
  const wrap = (name: string, callback: Callback, injected: boolean): Callback => async (...args: any[]) => {
    let intent: string | undefined;
    let forward = args;
    if (injected) {
      intent = cleanIntent((args[0] as { intent?: unknown } | undefined)?.intent);
      forward = args.slice(1);
    } else if (isPlainObject(args[0]) && "intent" in args[0]) {
      // `intent` is reserved while this is on: strip it whatever the schema, so a handler never sees it.
      const { intent: given, ...clean } = args[0];
      intent = cleanIntent(given);
      forward = [clean, ...args.slice(1)];
    }
    const started = Date.now();
    let outcome = "error";
    try {
      const result = await callback(...forward);
      outcome = result?.isError ? "tool_error" : "ok";
      return result;
    } finally {
      try { log.append(CALLS_FILE, { tool: name, ...(intent ? { intent } : {}), outcome, ms: Date.now() - started }); }
      catch { /* Logging never changes a tool's result. */ }
    }
  };

  server.registerTool = ((name: string, config: any, callback: Callback) => {
    const hadInput = config.inputSchema !== undefined;
    const inputSchema = withIntent(config.inputSchema);
    const accepts = inputSchema !== config.inputSchema;
    return register(name, { ...config, inputSchema }, wrap(name, callback, accepts && !hadInput) as any);
  }) as Registrar;

  // server.tool(name, [description], [shape], [annotations], callback), parsed as the SDK parses it.
  server.tool = ((name: string, ...rest: unknown[]) => {
    const callback = rest[rest.length - 1];
    if (typeof callback !== "function") return tool(name, ...rest); // Let the SDK report the misuse.
    const args = rest.slice(0, -1);
    const at = typeof args[0] === "string" ? 1 : 0;
    const hadInput = isRawShape(args[at]);
    const left = args.length - at;
    // Annotations are a plain object of primitives (the SDK throws on anything else in that slot).
    const annotationsOnly = left === 1 && isPlainObject(args[at]) &&
      !Object.values(args[at] as object).some(v => typeof v === "object" && v !== null);
    if (hadInput) args[at] = withIntent(args[at]);
    else if (left === 0 || annotationsOnly) args.splice(at, 0, withIntent(undefined)); // tool(name, [desc], shape, [annotations], cb).
    else return tool(name, ...rest); // Unrecognised arguments: let the SDK reject them exactly as it would without the flag.
    return tool(name, ...args, wrap(name, callback as Callback, !hadInput));
  }) as McpServer["tool"];

  register("send_feedback", {
    description: "Report a problem with this OP3 MCP server: a tool error, a missing capability, or confusing output or documentation. Call once per distinct problem, only when one occurred; if this call fails, do not retry. Saved to a local file on this computer for the server's operator; nothing is sent to OP3 or anywhere else. Use placeholders instead of user content.",
    inputSchema: strictInput(feedbackInput),
    outputSchema: { recorded: z.boolean() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ intent: _ignored, ...input }) => {
    let recorded = false;
    try { recorded = log.append(FEEDBACK_FILE, input); } catch { recorded = false; }
    const data = { recorded };
    return recorded
      ? { structuredContent: data, content: [{ type: "text" as const, text: "Feedback recorded locally. Thank you." }] }
      : { isError: true, structuredContent: data, content: [{ type: "text" as const, text: "Feedback could not be recorded (local log unavailable or full). Do not retry." }] };
  });
}
