import type { MangaInfoPerson } from "@paperback/types";
import type { AniListMedia, AniListStaffNode, Entry, Match } from "./models";
import { getCharacterImages, getDebugMode, getFallbackStatus, getThreshold } from "./utils";

const ANILIST_URL = "https://graphql.anilist.co";

// How many aliased queries go into a single POST. Note: AniList's rate limit counts
// one unit per alias, so batching saves HTTP requests/latency, not budget.
// If a group always comes back empty (query complexity), lower these.
const MEDIA_BATCH_SIZE = 5;
const MEDIA_WITH_CAST_BATCH_SIZE = 5;
const FALLBACK_BATCH_SIZE = 5;

// Hard caps sized on the rate limit (30 units / minute): in the worst case a detail page
// costs 10 (series) + 10 (fallback characters) + a few artists, so it fits in ONE window.
// Items beyond the cap are simply left without an image.
const MAX_SERIES = 10;
const MAX_FALLBACK_CHARACTERS = 10;

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------
// AniList: 30 units per minute, FIXED window that starts at the first request
// (the 429 `retry-after` is a countdown to the reset). The cost of a request is
// the number of aliases it contains. Remaining budget is read from
// `x-ratelimit-remaining` after every response, so we also notice requests made
// by someone else on the same IP.
//
// - "high" requests (series, artists) wait for the next window if it is close
//   (<= MAX_WAIT_MS), otherwise they are skipped.
// - "low" requests (character fallback) never wait and always leave
//   LOW_PRIORITY_KEEP units free for the high ones.
// - A skipped request returns null and its result is NEVER cached,
//   so it is retried the next time the page is opened.

const LIMIT = 30;
const RESERVE = 2; // safety margin
const LOW_PRIORITY_KEEP = 6;
const WINDOW_MS = 60_000;
const WINDOW_SLACK_MS = 2_000; // our window starts before the server sees the request
const MAX_WAIT_MS = 8_000;

type Priority = "high" | "low";

let windowEnd = 0; // estimated end of the current window
let used = 0; // units spent or reserved in the current window
let inFlightCost = 0; // reserved units whose response has not arrived yet
let requestSeq = 0;
let lastAppliedSeq = 0; // ignore out-of-order responses when syncing with the server
let lastSyncAt = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** True if we heard from the server (remaining budget) during the last window. */
const hasFreshServerInfo = () => Date.now() - lastSyncAt < WINDOW_MS;

/** Reserves `cost` units. Returns a sequence number, or null if the request must be skipped. */
async function acquire(cost: number, priority: Priority): Promise<number | null> {
  const cap = LIMIT - RESERVE - (priority === "low" ? LOW_PRIORITY_KEEP : 0);
  if (cost > cap) return null;

  const deadline = Date.now() + (priority === "high" ? MAX_WAIT_MS : 0);
  while (true) {
    const now = Date.now();
    if (now >= windowEnd) {
      windowEnd = now + WINDOW_MS + WINDOW_SLACK_MS; // new window: budget is full again
      used = 0;
    }
    if (used + cost <= cap) {
      // check and reservation are synchronous: parallel callers can't overbook
      used += cost;
      inFlightCost += cost;
      return ++requestSeq;
    }
    if (windowEnd > deadline) return null;
    await sleep(windowEnd - now + 50);
  }
}

/**
 * Runs one GraphQL query and returns `data`, or null on any failure / skip.
 * `data` is returned even if `errors` is present, so in a batched query one
 * failing alias doesn't discard the others.
 */
async function anilistQuery<T>(
  query: string,
  variables: Record<string, unknown>,
  cost = 1,
  priority: Priority = "high",
): Promise<T | null> {
  const seq = await acquire(cost, priority);
  if (seq === null) {
    debug(`budget not available for cost ${cost} (${priority}), request skipped`);
    return null;
  }

  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      inFlightCost -= cost;
    }
  };

  try {
    const [response, buffer] = await Application.scheduleRequest({
      url: ANILIST_URL,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    release();

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(response.headers ?? {})) {
      headers[key.toLowerCase()] = String(value);
    }

    // Sync with the server: the real remaining budget wins over our estimate.
    const remaining = Number(headers["x-ratelimit-remaining"]);
    if (Number.isFinite(remaining) && seq > lastAppliedSeq) {
      lastAppliedSeq = seq;
      lastSyncAt = Date.now();
      debug(`cost ${cost}, remaining ${remaining}, in flight ${inFlightCost}`);
      used = LIMIT - remaining + inFlightCost;
    }

    if (response.status === 429) {
      const retryAfter = Number(headers["retry-after"]) || 60; // countdown to the reset
      windowEnd = Math.max(windowEnd, Date.now() + retryAfter * 1000 + 500);
      used = LIMIT;
      lastSyncAt = Date.now();
      debug(`429, next window in ${retryAfter}s`);
      return null;
    }

    const json = JSON.parse(Application.arrayBufferToUTF8String(buffer));
    return (json?.data as T) ?? null;
  } catch {
    return null;
  } finally {
    release();
  }
}

// ---------------------------------------------------------------------------
// Text matching
// ---------------------------------------------------------------------------

/**
 * Converts text to a canonical form so both sides of a comparison look alike:
 * lowercase, no accents/macrons, only [a-z0-9] and single spaces,
 * and romaji long vowels unified (ou/oo -> o, uu -> u).
 */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ou|oo/g, "o")
    .replace(/uu/g, "u");
}

/** Levenshtein distance using two rows instead of the full matrix. */
function levenshteinDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

/** Score from 0 to 1 between two already-normalized strings. */
function similarity(q: string, c: string): number {
  if (!q || !c) return 0;
  if (q === c) return 1;

  // "First Last" vs "Last First"
  const sortTokens = (s: string) => s.split(" ").sort().join(" ");
  if (sortTokens(q) === sortTokens(c)) return 0.98;

  // Single word contained in the name, e.g. "sinon" in "shino asada sinon"
  if (!q.includes(" ") && c.split(" ").includes(q)) return 0.9;

  // Substring match
  if (c.includes(q) || q.includes(c)) return 0.82;

  return 1 - levenshteinDistance(q, c) / Math.max(q.length, c.length);
}
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Builds an Entry from an image and raw names; returns null if either is missing. */
function makeEntry(
  image: string | null | undefined,
  rawNames: (string | null | undefined)[],
): Entry | null {
  if (!image) return null;
  const names = rawNames.filter(isString).map(normalize).filter(Boolean);
  return names.length > 0 ? { image, names } : null;
}

/** Removes the nulls produced by makeEntry. */
function compact<T>(list: (T | null)[]): T[] {
  return list.filter((item): item is T => item !== null);
}

/** Best-scoring entry for `target`, or null if nothing reaches `threshold`. */
function findBestMatch(target: string, entries: Entry[], threshold: number): Match | null {
  let best: Match | null = null;

  for (const entry of entries) {
    for (const name of entry.names) {
      const score = similarity(target, name);
      if (!best || score > best.score) {
        best = { image: entry.image, score, matchedName: name };
      }
    }
  }
  return best && best.score >= threshold ? best : null;
}

/** Set the "debug" option in the extension settings to log how every name was resolved. */
function debug(message: string): void {
  if (getDebugMode()) console.log(`[AniList] ${message}`);
}

const formatMatch = (m: Match) => `"${m.matchedName}" (score ${m.score.toFixed(2)})`;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Keeps only the part before "|" (e.g. "Title | Alt" -> "Title"). */
const toSeriesName = (s: string) => s.split("|")[0].trim();

/** Empty and "original" series are not searched on AniList. */
const isSearchable = (name: string) => !!name && name.toLowerCase() !== "original";

const emptyPeople = (titles: string[]): MangaInfoPerson[] =>
  titles.map((title) => ({ title, imageUrl: "" }));

/** Removes duplicate media (the same series can appear in several searches). */
function dedupeMedia(list: AniListMedia[]): AniListMedia[] {
  const byKey = new Map<string, AniListMedia>();
  for (const media of list) {
    const key = media.id
      ? String(media.id)
      : `${media.title?.romaji ?? ""}_${media.title?.english ?? ""}`;
    if (!byKey.has(key)) byKey.set(key, media);
  }
  return Array.from(byKey.values());
}

// ---------------------------------------------------------------------------
// Batched queries
// ---------------------------------------------------------------------------

/**
 * Generic batching: sends `values` to AniList in groups, one POST per group.
 *
 * `buildField` receives a GraphQL variable name (e.g. "$v0") and returns the
 * field to query for it. This function takes care of the boilerplate
 * (aliases a0, a1..., variable declarations, mapping results back to values).
 *
 * Example of the query generated for 2 values:
 *   query ($v0: String, $v1: String) {
 *     a0: <buildField("$v0")>
 *     a1: <buildField("$v1")>
 *   }
 *
 * Returns: value -> result of its alias. Values whose request was skipped or
 * failed are NOT in the map, so callers can tell "not answered" from "no result"
 * and avoid caching the former.
 */
async function fetchBatched<T>(
  values: string[],
  batchSize: number,
  buildField: (variable: string) => string,
  priority: Priority = "high",
): Promise<Map<string, T>> {
  const results = new Map<string, T>();

  const run = async (group: string[]) => {
    const declarations = group.map((_, i) => `$v${i}: String`).join(", ");
    const fields = group.map((_, i) => `a${i}: ${buildField(`$v${i}`)}`).join("\n");
    const variables = Object.fromEntries(group.map((value, i) => [`v${i}`, value]));
    const data = await anilistQuery<Record<string, T>>(
      `query (${declarations}) { ${fields} }`,
      variables,
      group.length, // one rate-limit unit per alias
      priority,
    );
    if (!data) return;
    group.forEach((value, i) => {
      const result = data[`a${i}`];
      if (result !== undefined && result !== null) results.set(value, result);
    });
  };

  const groups = chunk(values, batchSize);
  if (groups.length > 1 && !hasFreshServerInfo()) {
    // Don't know the remaining budget yet: the first group goes alone and tells us.
    await run(groups[0]);
    await Promise.all(groups.slice(1).map(run));
  } else {
    await Promise.all(groups.map(run));
  }
  return results;
}

const MEDIA_FIELDS = `
  id
  title { romaji english native }
  coverImage { large }
`;

const CAST_FIELDS = `
  characters(perPage: 50, sort: [ROLE, RELEVANCE, FAVOURITES_DESC]) {
    nodes { name { full native alternative } image { large } }
  }
`;

/**
 * For each series name: the list of candidate media (best match first),
 * each with title + cover and, if `withCast`, the cast.
 * Series whose request was skipped are missing from the map.
 */
async function fetchMediaBySeries(
  seriesNames: string[],
  withCast: boolean,
): Promise<Map<string, AniListMedia[]>> {
  const batchSize = withCast ? MEDIA_WITH_CAST_BATCH_SIZE : MEDIA_BATCH_SIZE;

  const raw = await fetchBatched<{ media?: AniListMedia[] }>(
    seriesNames,
    batchSize,
    (v) => `Page(page: 1, perPage: 10) {
      media(search: ${v}, sort: SEARCH_MATCH) {
        ${MEDIA_FIELDS}
        ${withCast ? CAST_FIELDS : ""}
      }
    }`,
  );

  return new Map(
    Array.from(raw, ([name, data]) => [name, data.media ?? []] as [string, AniListMedia[]]),
  );
}

const fallbackCache = new Map<string, string>(); // character name -> url ("" if not found)

/**
 * Searches characters by name only (no series context). Low priority: it only
 * uses budget that the series/artist lookups don't need.
 * Uses Page { characters } instead of Character(search:) because the latter
 * returns an HTTP 404 error when nothing matches, while Page returns an empty list.
 * Returns: name -> image ("" if not found). Names that were not answered
 * (budget) are missing and are not cached.
 */
async function fetchFallbackImages(names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const name of names) {
    const cached = fallbackCache.get(name);
    if (cached !== undefined) out.set(name, cached);
    else missing.push(name);
  }

  if (missing.length > 0) {
    const raw = await fetchBatched<{ characters?: { image?: { large?: string } }[] }>(
      missing,
      FALLBACK_BATCH_SIZE,
      (v) => `Page(perPage: 1) {
        characters(search: ${v}, sort: SEARCH_MATCH) { image { large } }
      }`,
      "low",
    );
    for (const [name, data] of raw) {
      const image = data.characters?.[0]?.image?.large ?? "";
      fallbackCache.set(name, image);
      out.set(name, image);
    }
  }
  return out;
}

const STAFF_SEARCH_QUERY = `
  query ($search: String) {
    Page(perPage: 5) {
      staff(search: $search, sort: SEARCH_MATCH) {
        name { full native alternative }
        image { large }
        primaryOccupations
      }
    }
  }
`;

function resolveSeriesCovers(
  series: string[],
  mediaBySeries: Map<string, AniListMedia[]>,
  threshold: number,
): MangaInfoPerson[] {
  return series.map((title) => {
    const name = toSeriesName(title);
    if (!isSearchable(name)) return { title, imageUrl: "" };

    // Only candidates found by searching THIS series are considered.
    const entries = compact(
      (mediaBySeries.get(name) ?? []).map((media) =>
        makeEntry(media.coverImage?.large, [
          media.title?.english,
          media.title?.native,
          media.title?.romaji,
        ]),
      ),
    );

    const match = findBestMatch(normalize(name), entries, threshold);
    debug(`series "${title}" -> ${match ? formatMatch(match) : "not found"}`);
    return { title, imageUrl: match?.image ?? "" };
  });
}

async function resolveCharacterImages(
  characters: string[],
  mediaBySeries: Map<string, AniListMedia[]>,
  threshold: number,
): Promise<MangaInfoPerson[]> {
  // All characters of all series, as one flat list of entries.
  const castEntries = compact(
    dedupeMedia(Array.from(mediaBySeries.values()).flat()).flatMap((media) =>
      (media.characters?.nodes ?? []).map((char) =>
        makeEntry(char?.image?.large, [
          char?.name?.full,
          char?.name?.native,
          ...(char?.name?.alternative ?? []),
        ]),
      ),
    ),
  );

  const imageByName = new Map<string, string>();
  const notFoundInSeries: string[] = [];

  // Step 1: look inside the casts (free: no requests).
  for (const title of new Set(characters)) {
    const match = findBestMatch(normalize(title), castEntries, threshold);
    if (match) {
      imageByName.set(title, match.image);
      debug(`character "${title}" -> series cast: ${formatMatch(match)}`);
    } else {
      notFoundInSeries.push(title);
    }
  }

  // Step 2: one low-priority fallback for the ones still without an image.
  if (getFallbackStatus() && notFoundInSeries.length < MAX_FALLBACK_CHARACTERS) {
    const fallback = await fetchFallbackImages(notFoundInSeries);

    for (const title of notFoundInSeries) {
      const answered = fallback.has(title);
      const image = fallback.get(title) ?? "";
      if (image) imageByName.set(title, image);
      debug(`character "${title}" -> ${image ? "fallback" : answered ? "NOT FOUND" : "skipped"}`);
    }
  }

  return characters.map((title) => ({ title, imageUrl: imageByName.get(title) ?? "" }));
}

/**
 * Resolves series covers AND character images with the minimum number of requests.
 * Call this once and use both results, instead of calling the two wrappers below.
 */
export async function resolveSeriesAndCharacters(
  characterNames: string[],
  seriesArray: string[],
): Promise<{ series: MangaInfoPerson[]; characters: MangaInfoPerson[] }> {
  const characters = (characterNames ?? []).map((n) => n.trim()).filter(Boolean);
  const series = (seriesArray ?? []).map((s) => s.trim()).filter(Boolean);

  if (!getCharacterImages()) {
    return { series: emptyPeople(series), characters: emptyPeople(characters) };
  }

  const threshold = getThreshold();
  let seriesToLookup: string[] = [];
  if (series.length < MAX_SERIES) {
    seriesToLookup = Array.from(new Set(series.map(toSeriesName).filter(isSearchable)));
  }

  // The only request for series data: covers and casts come from this response.
  // Casts are heavier, so they are requested only if there are characters.
  const mediaBySeries = await fetchMediaBySeries(seriesToLookup, characters.length > 0);

  return {
    series: resolveSeriesCovers(series, mediaBySeries, threshold),
    characters: await resolveCharacterImages(characters, mediaBySeries, threshold),
  };
}

/** Character images only (wrapper kept for backwards compatibility). */
export async function resolveCharactersBySeriesFirst(
  characterNames: string[],
  seriesArray: string[],
): Promise<MangaInfoPerson[]> {
  return (await resolveSeriesAndCharacters(characterNames, seriesArray)).characters;
}

/** Series covers only (wrapper kept for backwards compatibility). */
export async function getSeriesPicture(seriesArray: string[]): Promise<MangaInfoPerson[]> {
  return (await resolveSeriesAndCharacters([], seriesArray)).series;
}

const staffCache = new Map<string, string>(); // artist name -> url ("" if not found)

/**
 * Searches a mangaka by name and returns their image.
 * Only staff with the "Mangaka" primary occupation are considered, which
 * filters out voice actors, animators, etc.
 */
export async function fetchStaffImage(name: string): Promise<string> {
  const cleaned = name.trim();
  if (!cleaned || !getCharacterImages()) return "";

  const cached = staffCache.get(cleaned);
  if (cached !== undefined) return cached;

  const data = await anilistQuery<{ Page?: { staff?: AniListStaffNode[] } }>(
    STAFF_SEARCH_QUERY,
    { search: cleaned },
    1,
    "high",
  );
  if (data === null) return ""; // skipped / failed / 429: don't cache, retry next time

  const entries = compact(
    (data.Page?.staff ?? [])
      .filter((p) => (p.primaryOccupations ?? []).some((o) => o.toLowerCase() === "mangaka"))
      .map((p) =>
        makeEntry(p.image?.large, [p.name?.full, p.name?.native, ...(p.name?.alternative ?? [])]),
      ),
  );

  const match = findBestMatch(normalize(cleaned), entries, getThreshold());
  debug(`staff "${cleaned}" -> ${match ? formatMatch(match) : "not found"}`);
  const image = match?.image ?? "";
  staffCache.set(cleaned, image);
  return image;
}
