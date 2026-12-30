# Changelog

User-visible changes to `@conorbronsdon/op3-mcp`. Versions before 0.4.0 are listed on the [GitHub releases page](https://github.com/conorbronsdon/op3-mcp/releases).

## Unreleased

### Fixed

- `op3_top_countries` with `by: "region"` no longer adds together regions that share a name in different countries, such as Punjab in India and in Pakistan. Each region now comes with its `countryCode`.

- `op3_top_countries` no longer presents a capped read as the whole window. OP3 returns records oldest first, so on a busy show the default "last 90 days" could hold only the first week. The response now has `complete`, and when it is `false`, a `counted` date range and a note that the numbers are partial. `sampleHitCap` is now read from OP3's continuation token, so it is no longer `true` when the window holds exactly `max_records` downloads.

- Every tool now rejects an argument it does not have, before any request, with an error that names it and lists the valid ones. Before, a mistyped filter was silently ignored and the answer looked filtered. `tools/list` advertises `additionalProperties: false`. A client that sends extra arguments will now get an error.

### Changed

- `op3_top_countries` reads up to 20,000 records by default (was 5,000). That is still one OP3 request. `max_records` now goes up to 100,000 (was 20,000), five requests.
- Tool descriptions give the date formats OP3 accepts, and say that `monthlyDownloads` is the trailing 30 days and that `op3_episode_downloads` covers recent episodes only.

## 0.4.0

### Added

- `op3_get_show` accepts a plain feed URL, such as `https://changelog.com/podcast/feed`, and encodes it for OP3 itself. Before, it took only a base64-encoded feed URL, a show UUID or a podcast:guid. Leading and trailing whitespace is ignored; the rest must match the feed URL OP3 has on record.
- Arguments are checked before any request goes to OP3. A `show_uuid` that is not 32 hex characters, or a `limit`, `episode_limit`, `window_days` or `max_records` that is not a whole number of at least 1, returns a tool error that names the argument and what it accepts. `tools/list` advertises the UUID pattern and integer minimums. Values above a documented cap are still lowered to the cap.

### Fixed

- Uppercase show UUIDs now work. OP3 answers HTTP 400 to an uppercase UUID, so every tool lowercases `show_uuid` before sending it, and `op3_get_show` lowercases a 32-hex identifier so it no longer 404s.
- `op3_show_downloads` no longer reports another show's numbers. If OP3's response is keyed by a different show, the tool returns an error naming the requested UUID instead of falling back to the first entry. A missing or malformed `showDownloadCounts` returns the "no download counts" note.

### Changed

- Tool descriptions say that `op3_downloads_timeseries` returns records oldest first, and that an `episode_id` comes from `op3_get_show` with `include_episodes`.

Full details: [#37](https://github.com/conorbronsdon/op3-mcp/pull/37).
