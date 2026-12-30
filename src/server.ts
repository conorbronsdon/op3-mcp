import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { OP3Client, OP3_MAX_PAGE_SIZE } from "./client.js";
import { aggregateBy, rankCounts, stripNulls } from "./shape.js";
import { strictInput } from "./strict-input.js";
import type { ShowDownloadCount } from "./types.js";

/** Most records op3_top_countries will read: five full OP3 pages. */
const MAX_GEO_RECORDS = 5 * OP3_MAX_PAGE_SIZE;

const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(stripNulls(data), null, 2) }],
});

export interface CreateServerOptions {
  /** Opt-in local agent feedback (stdio only). Runs before any tool registers; see agent-feedback.ts. */
  beforeRegistration?: (server: McpServer) => void;
}

export function createServer(client: OP3Client, options: CreateServerOptions = {}): McpServer {
  const server = new McpServer({
    name: "op3-mcp",
    version: "0.4.0",
  });

  // Before any registration, so every tool gains `intent` when agent feedback is on.
  options.beforeRegistration?.(server);

  // Every tool only reads from the OP3 API. Declare that explicitly: the MCP
  // spec defaults (readOnlyHint false, destructiveHint true) are the unsafe
  // values, so omitting annotations tells clients these tools may write.
  const readOnly = (title: string) => ({
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  });

  // OP3 show UUIDs are 32 hex characters. Checking the shape here turns a typo
  // or a pasted feed URL into a clear validation error instead of an OP3 404.
  // OP3 answers 400 ("Bad 'showUuid'") to an uppercase UUID, so normalize case.
  const showUuidArg = z
    .string()
    .trim()
    .regex(/^[0-9a-fA-F]{32}$/, {
      message:
        "show_uuid must be an OP3 show UUID: 32 hex characters, e.g. a18389b8a52d4112a782b32f40f73df6. Use op3_get_show to look one up from a feed URL or podcast:guid.",
    })
    .toLowerCase()
    .describe("OP3 show UUID (32 hex chars). Get it from op3_get_show or the show's OP3 stats page URL.");

  // Counts and caps must be whole numbers of at least 1. Values above a
  // documented cap are clamped by the handler, not rejected.
  const positiveInt = (name: string) =>
    z
      .number()
      .int({ message: `${name} must be a whole number.` })
      .min(1, { message: `${name} must be at least 1.` });

  const showIdArg = z
    .string()
    .trim()
    .min(1, { message: "identifier must not be empty." })
    .describe(
      "Show identifier: an OP3 show UUID (32 hex chars), a podcast:guid, a feed URL (e.g. https://changelog.com/podcast/feed; leading and trailing whitespace is ignored, otherwise it must match the URL OP3 stored exactly), or a base64-encoded feed URL.",
    );

  // --- Show lookup ---

  server.registerTool(
    "op3_get_show",
    {
      description:
        "Look up a podcast show on OP3 and get its UUID, title, podcast GUID, and stats page URL. Pass a show UUID, a podcast:guid, or the feed URL. This is the entry point: most other tools need the show UUID this returns. Set include_episodes to also list episodes (id, title, pubdate); an episode id can be passed as episode_id to op3_downloads_timeseries.",
      inputSchema: strictInput({
        identifier: showIdArg,
        include_episodes: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include the episode list. Off by default to keep the response small."),
        episode_limit: positiveInt("episode_limit")
          .optional()
          .default(10)
          .describe("Max episodes to return when include_episodes is true (default 10)."),
      }),
      annotations: readOnly("Look up OP3 show"),
    },
    async ({ identifier, include_episodes, episode_limit }) => {
      const show = await client.getShow(identifier, include_episodes);
      const out: Record<string, unknown> = {
        showUuid: show.showUuid,
        title: show.title,
        podcastGuid: show.podcastGuid,
        statsPageUrl: show.statsPageUrl,
      };
      if (include_episodes && show.episodes) {
        out.episodeCount = show.episodes.length;
        out.episodes = show.episodes.slice(0, episode_limit);
      }
      return json(out);
    },
  );

  // --- Show-level download summary ---

  server.registerTool(
    "op3_show_downloads",
    {
      description:
        "Get a show's recent download summary from OP3: downloads in the trailing 30 days (monthlyDownloads, not a calendar month), a breakdown of the last four weeks (oldest week first), and the average weekly downloads. Use this for 'how many downloads does my show get' questions. Needs a show UUID (from op3_get_show).",
      inputSchema: strictInput({
        show_uuid: showUuidArg,
      }),
      annotations: readOnly("Show download summary"),
    },
    async ({ show_uuid }) => {
      const data = await client.getShowDownloadCounts(show_uuid);
      // Guard the shape: a non-object here (an OP3 schema change) must read as
      // "no counts", not as other shows' keys ("0", "1", ...).
      const raw: unknown = data.showDownloadCounts;
      const counts: Record<string, ShowDownloadCount> =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, ShowDownloadCount>)
          : {};
      // OP3 keys the result by the lowercase show UUID it was asked for (checked
      // live). Match the key case-insensitively, and never fall back to another
      // key: that would report a different show's numbers under this UUID.
      const keys = Object.keys(counts);
      const key = keys.find((k) => k.toLowerCase() === show_uuid.toLowerCase());
      if (!key && keys.length > 0) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `OP3 returned download counts for a different show (${keys.join(", ")}), not the requested show ${show_uuid}. Not reporting them. Check the UUID with op3_get_show.`,
            },
          ],
        };
      }
      const found: unknown = key ? counts[key] : undefined;
      // The matched value must itself be an object; a number, string, null or
      // array (an OP3 schema change) would otherwise yield an output with no
      // counts and no note.
      const entry =
        found && typeof found === "object" && !Array.isArray(found)
          ? (found as ShowDownloadCount)
          : undefined;
      if (!entry) {
        return json({
          showUuid: show_uuid,
          note: "OP3 returned no download counts for this show. It may have no data yet, or the UUID may be wrong.",
        });
      }
      return json({
        showUuid: show_uuid,
        asof: data.asof,
        monthlyDownloads: entry.monthlyDownloads,
        weeklyAvgDownloads: entry.weeklyAvgDownloads,
        numWeeks: entry.numWeeks,
        // Most recent week last. (OP3's `days` bitmask is omitted — it is an
        // opaque per-day completeness flag, not useful to an agent.)
        weeklyDownloads: entry.weeklyDownloads,
      });
    },
  );

  // --- Episode-level downloads ---

  server.registerTool(
    "op3_episode_downloads",
    {
      description:
        "Get per-episode download counts for a show from OP3: for each recent episode, downloads in the first 1/3/7/30 days after publish and all-time. Good for comparing how episodes perform. OP3 returns only recent episodes (published around windowStart or later), so totalEpisodes and sort_by cover those, not the whole back catalog. Needs a show UUID. Use limit to cap how many episodes come back.",
      inputSchema: strictInput({
        show_uuid: showUuidArg,
        limit: positiveInt("limit")
          .optional()
          .default(10)
          .describe("Max episodes to return, newest first (default 10)."),
        sort_by: z
          .enum(["recent", "downloads_all", "downloads7"])
          .optional()
          .default("recent")
          .describe("Order results: recent (default), all-time downloads, or 7-day downloads."),
      }),
      annotations: readOnly("Episode download counts"),
    },
    async ({ show_uuid, limit, sort_by }) => {
      const data = await client.getEpisodeDownloadCounts(show_uuid);
      let episodes = data.episodes || [];
      if (sort_by === "downloads_all") {
        episodes = [...episodes].sort(
          (a, b) => (b.downloadsAll || 0) - (a.downloadsAll || 0),
        );
      } else if (sort_by === "downloads7") {
        episodes = [...episodes].sort(
          (a, b) => (b.downloads7 || 0) - (a.downloads7 || 0),
        );
      }
      return json({
        showUuid: data.showUuid,
        showTitle: data.showTitle,
        windowStart: data.minDownloadHour,
        windowEnd: data.maxDownloadHour,
        totalEpisodes: episodes.length,
        episodes: episodes.slice(0, Math.max(1, limit)),
      });
    },
  );

  // --- Top apps for a show ---

  server.registerTool(
    "op3_top_apps",
    {
      description:
        "Get the top podcast apps and players downloading a show, from OP3, over the last three calendar months. Returns each app with its download count and percent share. Answers 'what apps do my listeners use'. Needs a show UUID.",
      inputSchema: strictInput({
        show_uuid: showUuidArg,
        limit: positiveInt("limit")
          .optional()
          .default(10)
          .describe("Max apps to return, ranked by downloads (default 10)."),
      }),
      annotations: readOnly("Top listening apps"),
    },
    async ({ show_uuid, limit }) => {
      const data = await client.getTopAppsForShow(show_uuid);
      const { ranked, total } = rankCounts(data.appDownloads || {}, Math.max(1, limit));
      return json({
        showUuid: show_uuid,
        window: "last 3 calendar months",
        totalDownloads: total,
        appCount: Object.keys(data.appDownloads || {}).length,
        apps: ranked,
      });
    },
  );

  // --- Geography (computed from raw records) ---

  server.registerTool(
    "op3_top_countries",
    {
      description:
        "Get the top listener countries (or regions) for a show. OP3 has no geography query, so this counts raw download records by country, oldest first, over the last `window_days` days (90) unless you pass start. Each result has a download count and percent share. Check `complete` in the response: true means every download in the window was counted; false means max_records ran out and the numbers cover only the dates in `counted`, not the whole window. Report those dates, or raise max_records or shorten the window. Needs a show UUID.",
      inputSchema: strictInput({
        show_uuid: showUuidArg,
        by: z
          .enum(["country", "region"])
          .optional()
          .default("country")
          .describe("Aggregate by country code or by region (state/province) name. Each region comes with its countryCode, since names repeat across countries."),
        start: z
          .string()
          .optional()
          .describe("Start of the window (inclusive): a UTC date (2026-05-01), a UTC datetime ending in Z (2026-05-01T00:00:00Z), or a relative time (-7d, -24h). If omitted, defaults to window_days ago."),
        end: z
          .string()
          .optional()
          .describe("End of the window (exclusive), same formats as start. Defaults to now."),
        window_days: positiveInt("window_days")
          .optional()
          .default(90)
          .describe("When start is omitted, count this many days back from now (default 90). Ignored if start is set."),
        limit: positiveInt("limit")
          .optional()
          .default(10)
          .describe("Max countries/regions to return, ranked (default 10)."),
        max_records: positiveInt("max_records")
          .optional()
          .default(OP3_MAX_PAGE_SIZE)
          .describe(`Max download records to read (default ${OP3_MAX_PAGE_SIZE}, one OP3 request; cap ${MAX_GEO_RECORDS}, five requests). Raise it when the response has complete: false.`),
      }),
      annotations: readOnly("Top listener countries"),
    },
    async ({ show_uuid, by, start, end, window_days, limit, max_records }) => {
      const cap = Math.min(Math.max(100, max_records), MAX_GEO_RECORDS);
      // OP3 returns records ascending by time. Without a start, a capped
      // read would be the show's *oldest* downloads, which misrepresents current geography.
      // Default to a recent window so "top countries" means recent listeners.
      const windowDays = Math.max(1, window_days ?? 90);
      const effectiveStart =
        start ||
        new Date(Date.now() - windowDays * 86400000)
          .toISOString()
          .slice(0, 10);
      const { records, truncated } = await client.collectDownloadRecords({
        showUuid: show_uuid,
        start: effectiveStart,
        end,
        cap,
      });
      const field = by === "region" ? "regionName" : "countryCode";
      const { ranked, counted } = aggregateBy(records, field, Math.max(1, limit));
      return json({
        showUuid: show_uuid,
        aggregatedBy: by,
        complete: !truncated,
        note: truncated
          ? `PARTIAL: the window has more downloads than were read. These counts and shares cover only its oldest ${records.length} downloads (see counted), not the whole window. ${
              cap < MAX_GEO_RECORDS
                ? `Raise max_records (up to ${MAX_GEO_RECORDS}) or shorten the window`
                : "Shorten the window"
            } to count all of it.`
          : "Every download OP3 has for the window was counted (bots excluded). Shares are of downloads with a known location.",
        window: { start: effectiveStart, end: end || "now" },
        // The dates the numbers really cover, which is not the window when partial.
        counted: truncated
          ? { from: records[0]?.time, to: records[records.length - 1]?.time }
          : undefined,
        recordsSampled: records.length,
        recordsWithGeo: counted,
        sampleHitCap: truncated,
        results: ranked,
      });
    },
  );

  // --- Raw downloads time-series ---

  server.registerTool(
    "op3_downloads_timeseries",
    {
      description:
        "Fetch raw download records for a show from OP3 over a date range. Returns individual download events (time, country, app, device). This is the low-level feed behind the other tools. Use it when you need to filter by episode or a specific date window. OP3 returns records oldest first, so without start you get the show's earliest downloads; pass start for recent ones. Keep limit low (records are verbose). For totals or geography summaries, prefer op3_show_downloads / op3_top_countries.",
      inputSchema: strictInput({
        show_uuid: showUuidArg,
        start: z
          .string()
          .optional()
          .describe("Start time (inclusive): a UTC date (2026-06-01), a UTC datetime ending in Z (2026-06-01T00:00:00Z), or a relative time (-7d, -24h). Without it, records start from the show's first OP3 download."),
        end: z.string().optional().describe("End time (exclusive), same formats as start."),
        episode_id: z
          .string()
          .optional()
          .describe("Filter to a single episode by its OP3 episode id (the `id` field from op3_get_show with include_episodes)."),
        limit: positiveInt("limit")
          .optional()
          .default(20)
          .describe("Max records to return (default 20, cap 200). Records are verbose; keep this small."),
      }),
      annotations: readOnly("Raw download records"),
    },
    async ({ show_uuid, start, end, episode_id, limit }) => {
      const cappedLimit = Math.min(Math.max(1, limit), 200);
      const data = await client.getDownloads({
        showUuid: show_uuid,
        start,
        end,
        episodeId: episode_id,
        limit: cappedLimit,
      });
      const rows = (data.rows || []).slice(0, cappedLimit).map((r) => ({
        time: r.time,
        episodeId: r.episodeId,
        countryCode: r.countryCode,
        regionName: r.regionName,
        agentName: r.agentName,
        deviceType: r.deviceType,
        deviceName: r.deviceName,
        referrerName: r.referrerName,
      }));
      return json({
        showUuid: show_uuid,
        returned: rows.length,
        hasMore: Boolean(data.continuationToken),
        rows,
      });
    },
  );

  return server;
}
