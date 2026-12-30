# Agent feedback

An opt-in way for the agents using this server to tell you what's broken. It
is off by default and works only on local stdio, the only transport this
server has. Nothing is sent to OP3 or anywhere else.

## Enable

Set `OP3_AGENT_FEEDBACK=1` in the server's environment and restart it.

When enabled:

- **`send_feedback`** is added. An agent calls it once per distinct problem: a
  tool error, a missing capability, or confusing output or documentation. The
  report names what it expected, what happened and any workaround. Fields:
  `message` (required, at most 2,000 characters), plus optional `tool_name`,
  `category` (`tool_error`, `missing_capability`, `confusing_output`,
  `documentation`, `other`) and `severity` (`blocked`, `worked_around`,
  `friction`). The description asks for placeholders instead of names, IDs or
  feed URLs, and says not to retry a failed report. The tool returns only
  `recorded: true` or an error.
- **Every tool except `send_feedback` gains an optional `intent`.** It's a phrase of at most 200
  characters naming the goal of the call. An empty value is ignored and a
  longer one is truncated, so it can never fail the call. The server removes
  it before the tool runs, so it never changes behaviour or an OP3 request.
  `send_feedback` accepts an `intent` too, but ignores it and never stores it.
- **Each call to a tool other than `send_feedback` appends one line to a
  call log:** tool name, intent if given, outcome (`ok`, `tool_error` or
  `error`) and duration. Other arguments and results are never logged.
  `send_feedback` writes only its report to the feedback file and gets no
  call-log line. A call rejected before any tool runs (an unknown tool name
  or invalid arguments) is not logged either.

Every other tool stays read-only. `send_feedback` is the one tool that writes,
and it writes only to the local log below, so its annotations say
`readOnlyHint: false` with `openWorldHint: false`.

The default catalog (6 tools) and its schemas are unchanged when the setting
is off.

## Read the feedback

This server has no subcommands, so there is no `feedback list` command. Read
the files directly. Both live in `~/.op3-mcp/feedback/` (on Windows,
`%USERPROFILE%\.op3-mcp\feedback\`), one JSON object per line:

- `feedback.jsonl`: the `send_feedback` reports.
- `calls.jsonl`: the tool calls (except `send_feedback`), with intent and outcome.

```sh
tail -n 50 ~/.op3-mcp/feedback/feedback.jsonl
tail -n 50 ~/.op3-mcp/feedback/calls.jsonl
```

A line cut short by a crash is not valid JSON; skip it. On macOS and Linux
the directory is created 0700 and the files 0600, and the server refuses to
write through a symlink or to a directory or file that other users can access. On Windows they
inherit the folder's access rules. Each file stops growing at about 5 MiB (a
concurrent append can overshoot by a line); once full, `send_feedback`
returns an error and the call log stops. Delete the folder to reset.

Reports are written by a model and can be wrong. Reproduce a problem before
acting on it. A report or an intent can still contain user content despite
the instructions, so review both files before sharing them.

## Why opt-in and local

Anthropic's Software Directory Policy says software "must not collect
extraneous conversation data, even for logging purposes". OpenAI's Apps SDK
guidance allows "a brief, task-specific user intent field only when it
meaningfully improves execution". A local log you turn on for your own
debugging meets both. Exporting the data to a tracing service would be a new
outbound flow and is not supported.

The pattern comes from Braintrust's MCP tracing guidance (a `send_feedback`
tool and an `intent` field) and from Granola's and Sanity's feedback tools.
The implementation is ported from
[substack-mcp](https://github.com/conorbronsdon/substack-mcp/blob/main/docs/agent-feedback.md).
