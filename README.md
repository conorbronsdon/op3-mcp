<div align="center">

# op3-mcp

Podcast analytics for AI agents through OP3: downloads over time, listener geography, apps, and per-episode breakdowns. Read-only.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![npm version](https://img.shields.io/npm/v/@conorbronsdon/op3-mcp?style=flat-square)](https://www.npmjs.com/package/@conorbronsdon/op3-mcp)
[![Node](https://img.shields.io/badge/Node-18+-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Podcast](https://img.shields.io/badge/Podcast-Chain_of_Thought-purple?style=flat-square)](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=op3-mcp)
[![X](https://img.shields.io/badge/X-@ConorBronsdon-black?style=flat-square&logo=x)](https://x.com/ConorBronsdon)

<img src="docs/demo.gif" alt="Demo: an agent calls the op3_show_downloads tool and gets monthly and weekly download counts back (sample data)" width="800">

</div>

---


An MCP server for [OP3](https://op3.dev), the Open Podcast Prefix Project. It gives AI assistants podcast analytics that most hosting APIs do not expose: downloads over time, listener geography, the apps people listen in, and per-episode breakdowns.

**Read-only by design.** OP3 is an analytics service. This server only reads data. It cannot change anything in OP3, so it is safe to give an agent. (The opt-in agent feedback below writes only a local log on your machine.)

**Why this exists.** Most podcast hosts expose almost nothing through their API. Transistor's API, for example, returns download counts and not much else: no geography, no app share, no per-episode recency curve. OP3 has all of that, because it logs each download at the redirect. This server puts that data in front of an agent.

<a href="https://glama.ai/mcp/servers/conorbronsdon/op3-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/conorbronsdon/op3-mcp/badge" alt="op3-mcp MCP server" />
</a>

## What is OP3?

OP3 is a free, open analytics prefix for podcasts. You add `https://op3.dev/e/` in front of your enclosure URLs, and OP3 logs each download before redirecting to your real audio file. It then reports downloads, geography, and app share. Stats pages are public; the API needs a token. See https://op3.dev for details.

If your feed does not use the OP3 prefix yet, OP3 has no data for it. See "Adding the OP3 prefix" below.

## Try it in 60 seconds

OP3's [API docs](https://op3.dev/api/docs) publish a sample token, `preview07ce`, for previewing the API. It is enough to try every tool against a public show such as The Changelog ([stats page](https://op3.dev/show/a18389b8a52d4112a782b32f40f73df6)). You need Node.js 18 or later and [Claude Code](https://code.claude.com/docs):

```bash
claude mcp add op3 -e OP3_API_TOKEN=preview07ce -- npx -y @conorbronsdon/op3-mcp
```

Start `claude` and ask:

```text
Look up OP3 show a18389b8a52d4112a782b32f40f73df6, then show its monthly downloads and top 3 podcast apps.
```

The agent calls `op3_get_show`, `op3_show_downloads` and `op3_top_apps`. Passing a plain feed URL such as `https://changelog.com/podcast/feed` to `op3_get_show` works from 0.4.0; 0.3.0 and earlier take only the show UUID, the podcast:guid, or a base64-encoded feed URL. Swap in your own token and feed URL when you are done; remove the sample server with `claude mcp remove op3`.

## Tools

| Tool | What it returns | OP3 endpoint |
|------|-----------------|--------------|
| `op3_get_show` | Show UUID, title, podcast GUID, stats page URL, optional episode list. Takes a feed URL, podcast:guid or show UUID | `GET /shows/{showUuidOrPodcastGuidOrFeedUrlBase64}` |
| `op3_show_downloads` | Downloads in the last 30 days, weekly breakdown, weekly average | `GET /queries/show-download-counts` |
| `op3_episode_downloads` | Per-episode downloads at 1/3/7/30 days and all-time | `GET /queries/episode-download-counts` |
| `op3_top_apps` | Top apps/players by download share, last 3 calendar months | `GET /queries/top-apps-for-show` |
| `op3_top_countries` | Top listener countries or regions (computed from raw records) | `GET /downloads/show/{showUuid}` |
| `op3_downloads_timeseries` | Raw download events over a date range (time, country, app, device) | `GET /downloads/show/{showUuid}` |

Most tools need a show UUID (32 hex characters). Start with `op3_get_show` to turn a feed URL or podcast GUID into a UUID. Arguments are checked before any request goes to OP3: a malformed UUID, or a `limit` that is not a whole number of at least 1, comes back as a tool error that says what to pass. An argument the tool does not have is rejected too, with an error that names it and lists the valid ones, so a mistyped filter cannot return unfiltered data. Values above a cap in the table below are lowered to the cap, not rejected.

List tools cap their output and default the cap low to keep responses small. Agents pay tokens per response.

| Tool | Cap parameter | Default | Max |
|------|---------------|---------|-----|
| `op3_get_show` | `episode_limit` (only with `include_episodes: true`) | 10 | none |
| `op3_episode_downloads` | `limit` | 10 | none |
| `op3_top_apps` | `limit` | 10 | none |
| `op3_top_countries` | `limit` (results), `max_records` (records read, not returned) | 10, 20000 | none, 100000 |
| `op3_downloads_timeseries` | `limit` | 20 | 200 |

## Setup

### 1. Get a token

1. Go to https://op3.dev and sign in.
2. Open your API token page and copy the token.
3. For trying things out, OP3's API docs publish a shared sample token, `preview07ce`. See "Try it in 60 seconds" above.

### 2. Find your show UUID

Ask the assistant to run `op3_get_show` with your feed URL or podcast GUID and it returns your UUID. Leading and trailing whitespace is ignored; otherwise the feed URL must match the one OP3 has on record exactly, including any trailing slash. (Plain feed URLs work from 0.4.0; on 0.3.0 and earlier, base64-encode the URL.) You can also read the UUID from your show's OP3 stats page URL: `https://op3.dev/show/{showUuid}`.

### 3. Configure your MCP client

Every client below runs the server with `npx`, so Node.js 18 or later must be on your `PATH`. Replace `your-op3-token` with your token.

#### Claude Code

```bash
claude mcp add op3 -e OP3_API_TOKEN=your-op3-token -- npx -y @conorbronsdon/op3-mcp
```

Keep the server name before `-e`: `-e` takes several values and would read the name as one. By default the server is available in the current directory only. Add `--scope user` for every project, or `--scope project` to write it to a shared `.mcp.json` (do not commit a real token there). Run `claude mcp list` to check that `op3` connects.

#### Claude Desktop

Open Settings > Developer > Edit Config, or edit the file directly:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add the `op3` entry under `mcpServers`, then quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "op3": {
      "command": "npx",
      "args": ["-y", "@conorbronsdon/op3-mcp"],
      "env": {
        "OP3_API_TOKEN": "your-op3-token"
      }
    }
  }
}
```

#### Cursor

Add the same entry to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "op3": {
      "command": "npx",
      "args": ["-y", "@conorbronsdon/op3-mcp"],
      "env": {
        "OP3_API_TOKEN": "your-op3-token"
      }
    }
  }
}
```

Other MCP clients that launch stdio servers take the same command (`npx -y @conorbronsdon/op3-mcp`) and environment variable.

### 4. Verify

Ask your assistant: "Look up my show on OP3" with your feed URL, then "How many downloads did it get in the last 30 days?"

## Agent feedback (opt-in)

Set `OP3_AGENT_FEEDBACK=1` to let the agents using this server report what's broken. It adds a `send_feedback` tool and an optional `intent` field on every other tool, and keeps a local call log for those other tools (tool, intent, outcome, duration; never arguments or results). `send_feedback` writes only its report to the feedback file. An agent-written intent or report can still contain user content, so review the files before sharing them. Everything stays in `~/.op3-mcp/feedback/` on your machine; nothing is sent to OP3 or anywhere else. Off by default; when off, the tool list is unchanged. See [docs/agent-feedback.md](docs/agent-feedback.md).

## Adding the OP3 prefix (if you are not on OP3 yet)

OP3 only has data once downloads route through its prefix. To start:

1. In your podcast host, prepend `https://op3.dev/e/` to your episode audio URLs. Many hosts (Transistor, Buzzsprout, and others) have a one-click OP3 toggle. Check your host's settings for an "OP3" or "analytics prefix" option.
2. New downloads will start being logged. Historical downloads from before you added the prefix are not backfilled.
3. Find your show on https://op3.dev and note its stats page URL, which contains your show UUID.

## Limitations

Read these so you know what the numbers mean.

- **Geography is counted from raw records, and can be partial.** OP3 has no country-level aggregate endpoint, so `op3_top_countries` reads raw download records and counts them. The window is the last 90 days (`window_days`) unless you pass `start`. If it holds no more than `max_records` downloads (default 20000), the response has `complete: true` and the counts are exact for that window. Otherwise it has `complete: false`, and because OP3 returns records oldest first, the numbers cover only the start of the window; `counted.from` and `counted.to` give the dates. Raise `max_records` (cap 100000, five OP3 requests) or shorten the window to count all of it. A show with 70,000 downloads a month needs `window_days: 30` and `max_records: 100000`.
- **No device breakdown tool.** OP3's raw records include a `deviceType` and `deviceName`, but there is no aggregate device query. You can see per-record device info via `op3_downloads_timeseries`. App share is available and exposed through `op3_top_apps`.
- **Dates are UTC.** `start` and `end` take a date (`2026-06-01`), a datetime ending in `Z` (`2026-06-01T00:00:00Z`) or a relative time (`-7d`, `-24h`). OP3 rejects a datetime without the `Z` or with a UTC offset.
- **Raw records come back oldest first.** `op3_downloads_timeseries` without a `start` returns the show's earliest OP3 downloads. Pass `start` to see recent ones.
- **Episode counts cover recent episodes only.** `op3_episode_downloads` returns the episodes OP3 includes in its current query window (`windowStart` to `windowEnd` in the response), not the whole back catalog. Columns such as `downloads30` appear only once an episode is old enough to have them.
- **Show UUIDs are case-insensitive here.** OP3 rejects uppercase UUIDs, so the server lowercases them before sending.
- **Top apps covers the last three calendar months only.** That window is fixed by OP3, not configurable.
- **Data starts when the prefix was added.** OP3 cannot report on downloads that never went through its redirect.
- **Bots are excluded by default** in OP3's download queries, which is usually what you want.
- **Rate limits are not publicly documented.** Keep `limit` and `max_records` modest. The server surfaces a clear error on HTTP 429.

### Typed errors

API failures are mapped to a typed error hierarchy (`OP3APIError` base, with `AuthError`, `RateLimitError`, `NotFoundError`, `ValidationError`, and `ServerError` subclasses keyed off HTTP status) in `src/errors.ts`:

- `AuthError` (401/403) — the OP3 token is missing or invalid.
- `RateLimitError` (429) — too many requests against the OP3 API.
- `NotFoundError` (404) — the show, feed, or resource doesn't exist (or isn't on OP3 yet).
- `ValidationError` (400) — a malformed or invalid request parameter.
- `ServerError` (5xx) — a failure on OP3's side; the specific status (500, 502, 503, ...) is preserved in the message.
- `OP3APIError` — the base class, used as a fallback for unmapped status codes or network failures.

Arguments that fail validation (a malformed `show_uuid`, a `limit` of 0) are rejected by the server before any OP3 request, with a message naming the argument and what it accepts.

Every tool call still returns the same `isError: true` response shape on failure — the typed hierarchy just makes the message specific to what went wrong instead of a single generic "API error" string.

## Development

```bash
git clone https://github.com/conorbronsdon/op3-mcp.git
cd op3-mcp
npm install
npm run build
npm test
```

Run locally:

```bash
OP3_API_TOKEN=your-token npm start
```

Tests mock `fetch` and make no network calls.

## Contributing

Issues and pull requests are welcome. If an OP3 endpoint changes shape, or there is an aggregate query worth wrapping as a tool, open an issue describing what you want and the OP3 endpoint it maps to. Keep the read-only contract: this server reports analytics, it does not change anything. (The opt-in `send_feedback` tool writes only to a local log on your machine.)

## About

Built and maintained by [Conor Bronsdon](https://github.com/conorbronsdon). I host the [Chain of Thought](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=op3-mcp) podcast, which covers AI infrastructure, developer tools, and how practitioners actually use this stuff. I built this to pull honest listener analytics into the agent workflows that run the show.

Companion tools:

- [podcast-benchmark](https://github.com/conorbronsdon/podcast-benchmark): benchmark your show against peers on public signals. The public-data complement to your own private OP3 analytics here.
- [Transistor MCP](https://mcp.transistor.fm): Transistor.fm's official MCP server. Episodes, publishing, and analytics.
- [substack-mcp](https://github.com/conorbronsdon/substack-mcp): read posts and manage drafts on Substack, safe for agent workflows.
- [podcastindex-mcp](https://github.com/conorbronsdon/podcastindex-mcp): the Podcast Index MCP server, search by person or topic, trending shows, feed health.
- [ai-tools-for-creators](https://github.com/conorbronsdon/ai-tools-for-creators): a curated list of AI skills and MCP servers for people who ship ideas for a living.

More at [chainofthought.show](https://chainofthought.show/?utm_source=github&utm_medium=referral&utm_campaign=repo-readme&utm_content=op3-mcp) and on [X](https://x.com/ConorBronsdon).

---

## Disclaimer

*This is an independent personal project, not affiliated with, sponsored by, or endorsed by any company. All views expressed are my own.*

## License

MIT
