# Security

This server is read-only: it queries the OP3 API and changes nothing (the one opt-in exception, a local feedback log, is below). The main thing worth protecting is your `OP3_API_TOKEN`, which is read from the environment and never logged.

- **Agent feedback (opt-in, off by default).** With `OP3_AGENT_FEEDBACK=1`, the server keeps a local call log for every tool except `send_feedback` (tool name, an optional agent-supplied `intent` of at most 200 characters, outcome, duration) and stores `send_feedback` reports, which get no call-log line, in files under `~/.op3-mcp/feedback/`. On macOS and Linux those files are owner-only (directory 0700, files 0600); on Windows they inherit the folder's access rules. Tool arguments, results and the token are never logged, and nothing is sent anywhere. An agent can still put user content in a report or an intent, so review the files before sharing them. See [docs/agent-feedback.md](docs/agent-feedback.md).

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: open the **Security** tab on this repo and click **Report a vulnerability**. Do not open a public issue for security problems.

I aim to respond within a week. Credit goes to the reporter in the fix notes unless you prefer otherwise.
