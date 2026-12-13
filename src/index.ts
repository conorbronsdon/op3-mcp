#!/usr/bin/env node

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { OP3Client } from "./client.js";
import { createServer } from "./server.js";

async function main() {
  const token = process.env.OP3_API_TOKEN || "";

  if (!token) {
    console.error(
      "Warning: OP3_API_TOKEN is not set. Tools will error until a token is configured.",
    );
    console.error(
      "Get a token by signing in at https://op3.dev and opening your API token page. See README.md.",
    );
  }

  const client = new OP3Client(token);
  let beforeRegistration: ((server: McpServer) => void) | undefined;
  if (process.env.OP3_AGENT_FEEDBACK === "1") {
    // Opt-in and local: the file-writing module loads only when asked for. See docs/agent-feedback.md.
    const { enableAgentFeedback, FeedbackLog, feedbackDir } = await import("./agent-feedback.js");
    const log = new FeedbackLog(feedbackDir());
    beforeRegistration = server => enableAgentFeedback(server, log);
  }
  const server = createServer(client, { beforeRegistration });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("OP3 MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
