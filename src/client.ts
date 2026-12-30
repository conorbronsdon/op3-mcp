import {
  extractErrorDetail,
  mapHttpStatusToError,
  OP3APIError,
} from "./errors.js";
import type {
  DownloadRecord,
  DownloadsResponse,
  EpisodeDownloadCountsResponse,
  ShowDownloadCountsResponse,
  ShowInfoResponse,
  TopAppsForShowResponse,
} from "./types.js";

const BASE_URL = "https://op3.dev/api/1";
const VERSION = "0.4.0";

/** Largest `limit` OP3 accepts on /downloads; anything higher is an HTTP 400. */
export const OP3_MAX_PAGE_SIZE = 20000;

/**
 * Path segment for GET /shows/{id}. OP3 routes a feed URL only as urlsafe
 * base64 matching `[0-9a-zA-Z_-]{15,}=*`, with the `=` padding literal in the
 * path. Percent-encoding the padding to `%3D` (or sending standard base64's
 * `+` and `/`) misses that route and OP3 answers 404. Standard base64 is
 * mapped to the urlsafe alphabet; podcast:guids contain none of `+`, `/` or
 * `=`, so they pass through unchanged. A plain http(s) feed URL is base64
 * encoded first, and a show UUID is lowercased.
 */
export function showPathSegment(identifier: string): string {
  const id = identifier.trim();
  // OP3's route only matches a lowercase show UUID; an uppercase one would
  // fall through to the base64 branch and 404.
  if (/^[0-9a-fA-F]{32}$/.test(id)) return id.toLowerCase();
  // A plain feed URL is encoded here, so callers do not have to base64 it.
  // OP3 matches the feed URL exactly as stored, trailing slash included.
  if (/^https?:\/\//i.test(id)) {
    return Buffer.from(id, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  }
  const urlSafe = id.replace(/\+/g, "-").replace(/\//g, "_");
  return encodeURIComponent(urlSafe).replace(/%3D/g, "=");
}

/**
 * Client for the OP3 API (op3.dev). All endpoints here are read-only and map
 * directly to documented OP3 routes — see https://op3.dev/api/docs.
 */
export class OP3Client {
  private token: string;

  constructor(token: string) {
    this.token = token;
  }

  private async request<T>(
    path: string,
    params: Record<string, string | number | undefined> = {},
  ): Promise<T> {
    const url = new URL(`${BASE_URL}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    // The token travels only in the Authorization header. OP3 also accepts a
    // `?token=` query param, but a secret in the URL ends up in proxy, CDN and
    // server access logs. OP3 resolves the caller once for every /api/1 route
    // and prefers the bearer header when present, so the header alone works
    // for every endpoint this client calls.

    const endpoint = url.pathname;
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json",
          "User-Agent": `op3-mcp/${VERSION}`,
          ...(this.token
            ? { Authorization: `Bearer ${this.token}` }
            : {}),
        },
      });
    } catch (err) {
      throw new OP3APIError(
        0,
        `Network error reaching OP3: ${err instanceof Error ? err.message : String(err)}`,
        endpoint,
      );
    }

    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      const identifier = params.showUuid ? String(params.showUuid) : endpoint;
      const detail = extractErrorDetail(bodyText, "unknown error");
      throw mapHttpStatusToError(response.status, detail, endpoint, identifier);
    }

    return (await response.json()) as T;
  }

  /** GET /shows/{showUuidOrPodcastGuidOrFeedUrlBase64} */
  async getShow(
    identifier: string,
    includeEpisodes = false,
  ): Promise<ShowInfoResponse> {
    return this.request<ShowInfoResponse>(`/shows/${showPathSegment(identifier)}`, {
      episodes: includeEpisodes ? "include" : undefined,
    });
  }

  /** GET /queries/show-download-counts?showUuid=... */
  async getShowDownloadCounts(
    showUuid: string,
  ): Promise<ShowDownloadCountsResponse> {
    return this.request<ShowDownloadCountsResponse>(
      "/queries/show-download-counts",
      { showUuid },
    );
  }

  /** GET /queries/episode-download-counts?showUuid=... */
  async getEpisodeDownloadCounts(
    showUuid: string,
  ): Promise<EpisodeDownloadCountsResponse> {
    return this.request<EpisodeDownloadCountsResponse>(
      "/queries/episode-download-counts",
      { showUuid },
    );
  }

  /** GET /queries/top-apps-for-show?showUuid=... */
  async getTopAppsForShow(
    showUuid: string,
  ): Promise<TopAppsForShowResponse> {
    return this.request<TopAppsForShowResponse>(
      "/queries/top-apps-for-show",
      { showUuid },
    );
  }

  /**
   * GET /downloads/show/{showUuid} — raw download records.
   * Used directly for time-range queries and as the source for the
   * client-side country aggregation (OP3 has no top-countries endpoint).
   */
  async getDownloads(args: {
    showUuid: string;
    start?: string;
    end?: string;
    episodeId?: string;
    limit?: number;
  }): Promise<DownloadsResponse> {
    return this.request<DownloadsResponse>(
      `/downloads/show/${encodeURIComponent(args.showUuid)}`,
      {
        format: "json",
        start: args.start,
        end: args.end,
        episodeId: args.episodeId,
        limit: args.limit,
      },
    );
  }

  /**
   * Page through download records up to `cap`, following continuationToken.
   * Country/region breakdowns are not a native OP3 query, so we aggregate
   * from the raw records here.
   *
   * Records arrive oldest first, so a truncated result holds the start of the
   * window, not a cross-section of it. `truncated` comes from OP3's
   * continuation token: true means OP3 reported more records than are returned.
   */
  async collectDownloadRecords(args: {
    showUuid: string;
    start?: string;
    end?: string;
    episodeId?: string;
    cap: number;
  }): Promise<{ records: DownloadRecord[]; truncated: boolean }> {
    const records: DownloadRecord[] = [];
    let token: string | undefined;

    do {
      const page = await this.request<DownloadsResponse>(
        `/downloads/show/${encodeURIComponent(args.showUuid)}`,
        {
          format: "json",
          start: args.start,
          end: args.end,
          episodeId: args.episodeId,
          limit: Math.min(args.cap - records.length, OP3_MAX_PAGE_SIZE),
          continuationToken: token,
        },
      );
      records.push(...(page.rows || []));
      token = page.continuationToken;
      if (!page.rows || page.rows.length === 0) break;
    } while (token && records.length < args.cap);

    return {
      records: records.slice(0, args.cap),
      truncated: Boolean(token) || records.length > args.cap,
    };
  }
}
