import type { MangaInfoPerson } from "@paperback/types";
import type { AniListMedia, AniListStaffNode, Entry, Match } from "./models";
import {
  debugPrint,
  getCharacterImages,
  getFallbackStatus,
  getThreshold,
} from "./utils";

const ANILIST_URL = "https://graphql.anilist.co";
const BATCH_SIZE = 5;
const MAX_SERIES = 10;
const MAX_FALLBACK_CHARACTERS = 10;

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

const LIMIT = 30;
const RESERVE = 2; // safety margin
const WINDOW_MS = 62_000; // 60 s + 2 s: our window starts slightly before the server's
const MAX_WAIT_MS = 8_000; // longest we are willing to wait for the next window
let windowEnd = 0; // estimated end of the current window
let used = 0; // units spent in the current window

const sleep = (ms: number) => Application.sleep(ms / 1000);
/** Units that can be spent right now without waiting. */
export function budgetLeft(): number {
  return Date.now() >= windowEnd ? LIMIT - RESERVE : Math.max(0, LIMIT - RESERVE - used);
}

/** Reserves `cost` units. Returns false if the request must be skipped. */
async function acquire(cost: number, canWait: boolean): Promise<boolean> {
  const deadline = Date.now() + (canWait ? MAX_WAIT_MS : 0);
  while (true) {
    const now = Date.now();
    if (now >= windowEnd) {
      windowEnd = now + WINDOW_MS; // new window: budget is full again
      used = 0;
    }
    if (used + cost <= LIMIT - RESERVE) {
      used += cost; // check and reservation are synchronous: parallel callers can't overbook
      return true;
    }
    if (windowEnd > deadline) return false;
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
  canWait = true,
): Promise<T | null> {
  if (!(await acquire(cost, canWait))) {
    debug(`budget not available for cost ${cost}, request skipped`);
    return null;
  }
  try {
    const [response, buffer] = await Application.scheduleRequest({
      url: ANILIST_URL,
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });

    // The server knows the real budget (also what others spent on this IP).
    const remaining = Number(response.headers?.["x-ratelimit-remaining"]);
    if (Number.isFinite(remaining)) {
      used = Math.max(used, LIMIT - remaining);
      debug(`cost ${cost}, remaining ${remaining}`);
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers?.["retry-after"]) || 60; // countdown to the reset
      windowEnd = Date.now() + retryAfter * 1000 + 500;
      used = LIMIT;
      debug(`429, next window in ${retryAfter}s`);
      return null;
    }

    const json = JSON.parse(Application.arrayBufferToUTF8String(buffer));
    return (json?.data as T) ?? null;
  } catch {
    return null;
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
  debugPrint(`[AniList] ${message}`);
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
  buildField: (variable: string) => string,
  canWait = true,
): Promise<Map<string, T>> {
  const results = new Map<string, T>();

  await Promise.all(
    chunk(values, BATCH_SIZE).map(async (group) => {
      const declarations = group.map((_, i) => `$v${i}: String`).join(", ");
      const fields = group.map((_, i) => `a${i}: ${buildField(`$v${i}`)}`).join("\n");
      const variables = Object.fromEntries(group.map((value, i) => [`v${i}`, value]));
      const data = await anilistQuery<Record<string, T>>(
        `query (${declarations}) { ${fields} }`,
        variables,
        group.length, // one rate-limit unit per alias
        canWait,
      );
      if (!data) return;
      group.forEach((value, i) => {
        const result = data[`a${i}`];
        if (result !== undefined && result !== null) results.set(value, result);
      });
    }),
  );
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
  const raw = await fetchBatched<{ media?: AniListMedia[] }>(
    seriesNames,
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

// ---------------------------------------------------------------------------
// Persistent cache (Application.setState)
// ---------------------------------------------------------------------------
// name -> image url ("" = AniList answered but nothing was found). Loaded from the
// saved state on first use, written back by save() only when something changed.
// Entries expire: found images after 7 days, "not found" after 2 days (AniList keeps
// adding characters). Only definitive answers are stored, never skipped requests.

const TTL_FOUND_MS = 30 * 24 * 3600 * 1000;
const TTL_MISSING_MS = 2 * 24 * 3600 * 1000;
const MAX_CACHE_ENTRIES = 2000; // per cache: the oldest are dropped on save
type CacheEntry = { image: string; at: number };

const isExpired = (e: CacheEntry, now = Date.now()) =>
  now - e.at > (e.image ? TTL_FOUND_MS : TTL_MISSING_MS);

class NameCache {
  private map = new Map<string, CacheEntry>();
  private loaded = false;
  private dirty = false;

  constructor(private readonly storageKey: string) {}

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = Application.getState(this.storageKey);
      if (typeof raw !== "string") {
        debug(`cache "${this.storageKey}": nothing saved yet`);
        return;
      }
      const stored = JSON.parse(raw) as Record<string, [string, number]>;
      let expired = 0;
      for (const [name, [image, at]] of Object.entries(stored)) {
        const entry = { image, at };
        if (isExpired(entry)) expired++;
        else this.map.set(name, entry);
      }
      debug(`cache "${this.storageKey}": loaded ${this.map.size} entries, ${expired} expired`);
    } catch {
      debug(`cache "${this.storageKey}": saved state unreadable, starting empty`);
    }
  }

  get(name: string): string | undefined {
    this.load();
    const entry = this.map.get(name);
    if (!entry) return undefined;
    if (isExpired(entry)) {
      this.map.delete(name);
      this.dirty = true;
      return undefined;
    }
    return entry.image;
  }

  has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  set(name: string, image: string): void {
    this.load();
    this.map.delete(name); // re-insert at the end: the Map keeps the most recent last
    this.map.set(name, { image, at: Date.now() });
    this.dirty = true;
  }

  save(): void {
    if (!this.dirty) return;
    this.dirty = false;
    if (this.map.size > MAX_CACHE_ENTRIES) {
      this.map = new Map(Array.from(this.map).slice(-MAX_CACHE_ENTRIES));
    }
    const out: Record<string, [string, number]> = {};
    for (const [name, e] of this.map) out[name] = [e.image, e.at];
    try {
      Application.setState(JSON.stringify(out), this.storageKey);
      debug(`cache "${this.storageKey}": saved ${this.map.size} entries`);
    } catch {
      debug(`cache "${this.storageKey}": save FAILED (in-memory cache still works)`);
    }
  }

  clear(): void {
    this.map.clear();
    this.loaded = true;
    this.dirty = true;
    this.save();
  }
}

const seriesCache = new NameCache("anilist_series_covers"); // series name -> cover url
const characterCache = new NameCache("anilist_character_images"); // character name -> url
const staffCache = new NameCache("anilist_staff_images"); // artist name -> url

/** Empties the three caches (e.g. from a settings button, after changing the threshold). */
export function clearAnilistCache(): void {
  seriesCache.clear();
  characterCache.clear();
  staffCache.clear();
}

/**
 * Searches characters by name only (no series context). Optional: it never waits
 * for budget and only sends what can be paid right now (and at most
 * MAX_FALLBACK_CHARACTERS per request).
 * Uses Page { characters } instead of Character(search:) because the latter
 * returns an HTTP 404 error when nothing matches, while Page returns an empty list.
 * Returns: name -> image ("" if not found). Names that were not answered
 * (cap or budget) are missing from the map.
 */
async function fetchFallbackImages(names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const affordable = names.slice(0, Math.min(MAX_FALLBACK_CHARACTERS, budgetLeft()));
  debug(
    `fallback: ${affordable.length} requested, ${names.length - affordable.length} left for later`,
  );
  if (affordable.length === 0) return out;

  const raw = await fetchBatched<{ characters?: { image?: { large?: string } }[] }>(
    affordable,
    (v) => `Page(perPage: 1) {
      characters(search: ${v}, sort: SEARCH_MATCH) { image { large } }
    }`,
    false, // never wait: the fallback is optional
  );
  for (const [name, data] of raw) {
    out.set(name, data.characters?.[0]?.image?.large ?? "");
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

/** Matches each requested series against its AniList results and caches the cover. */
function cacheSeriesCovers(mediaBySeries: Map<string, AniListMedia[]>, threshold: number): void {
  for (const [name, medias] of mediaBySeries) {
    // Only candidates found by searching THIS series are considered.
    const entries = compact(
      medias.map((media) =>
        makeEntry(media.coverImage?.large, [
          media.title?.english,
          media.title?.native,
          media.title?.romaji,
        ]),
      ),
    );
    const match = findBestMatch(normalize(name), entries, threshold);
    debug(`series "${name}" -> searched: ${match ? formatMatch(match) : "not found"}`);
    seriesCache.set(name, match?.image ?? "");
  }
}

/** Resolves the `pending` characters (not in cache yet) and stores them in the cache. */
async function resolveCharacterImages(
  pending: string[],
  mediaBySeries: Map<string, AniListMedia[]>,
  threshold: number,
): Promise<void> {
  if (pending.length === 0) return;

  // All characters of all requested series, as one flat list of entries.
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

  // Step 1: look inside the casts (free: no requests).
  const notFoundInSeries: string[] = [];
  for (const title of pending) {
    const match = findBestMatch(normalize(title), castEntries, threshold);
    if (match) {
      characterCache.set(title, match.image);
      debug(`character "${title}" -> series cast: ${formatMatch(match)}`);
    } else {
      notFoundInSeries.push(title);
    }
  }

  // Step 2: fallback for the ones still without an image.
  if (getFallbackStatus() && notFoundInSeries.length > 0) {
    const fallback = await fetchFallbackImages(notFoundInSeries);
    for (const title of notFoundInSeries) {
      const image = fallback.get(title);
      if (image === undefined) {
        debug(`character "${title}" -> skipped`);
        continue; // not answered: not cached, retried next time
      }
      characterCache.set(title, image);
      debug(`character "${title}" -> ${image ? "fallback" : "NOT FOUND"}`);
    }
  }
}

/**
 * Resolves series covers AND character images with the minimum number of requests.
 * Call this once and use both results.
 * Everything answered by AniList is cached by name; what is not cached yet is searched
 * (at most MAX_SERIES series and MAX_FALLBACK_CHARACTERS characters per call), so
 * reopening a gallery completes it little by little.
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
  const uniqueCharacters = Array.from(new Set(characters));
  const pending = uniqueCharacters.filter((c) => !characterCache.has(c));
  const uniqueSeries = Array.from(new Set(series.map(toSeriesName).filter(isSearchable)));
  const uncovered = uniqueSeries.filter((n) => !seriesCache.has(n));

  for (const name of uniqueSeries) if (seriesCache.has(name)) debug(`series "${name}" -> cache`);
  for (const name of uniqueCharacters)
    if (!pending.includes(name)) debug(`character "${name}" -> cache`);
  debug(
    `series: ${uniqueSeries.length - uncovered.length} in cache, ${uncovered.length} to search`,
  );
  debug(
    `characters: ${uniqueCharacters.length - pending.length} in cache, ${pending.length} to search`,
  );

  // Only series without a cover are requested. Series already covered are NOT requested
  // again just to read their cast: characters not found in the cast of the new series
  // are handled by the fallback.
  const seriesToLookup = uncovered.slice(0, MAX_SERIES);
  if (uncovered.length > seriesToLookup.length) {
    debug(`series: ${uncovered.length - seriesToLookup.length} left for later (cap ${MAX_SERIES})`);
  }

  // The only request for series data: covers and casts come from this response.
  // Casts are heavier, so they are requested only if some character is pending.
  const mediaBySeries = await fetchMediaBySeries(seriesToLookup, pending.length > 0);
  cacheSeriesCovers(mediaBySeries, threshold);
  await resolveCharacterImages(pending, mediaBySeries, threshold);
  seriesCache.save();
  characterCache.save();

  return {
    series: series.map((title) => ({
      title,
      imageUrl: seriesCache.get(toSeriesName(title)) ?? "",
    })),
    characters: characters.map((title) => ({ title, imageUrl: characterCache.get(title) ?? "" })),
  };
}

/**
 * Searches a mangaka by name and returns their image.
 * Only staff with the "Mangaka" primary occupation are considered, which
 * filters out voice actors, animators, etc.
 */
export async function fetchStaffImage(name: string): Promise<string> {
  const cleaned = name.trim();
  if (!cleaned || !getCharacterImages()) return "";

  const cached = staffCache.get(cleaned);
  if (cached !== undefined) {
    debug(`staff "${cleaned}" -> cache`);
    return cached;
  }

  const data = await anilistQuery<{ Page?: { staff?: AniListStaffNode[] } }>(STAFF_SEARCH_QUERY, {
    search: cleaned,
  });
  if (data === null) return ""; // skipped / failed / 429: don't cache, retry next time

  const entries = compact(
    (data.Page?.staff ?? [])
      .filter((p) => (p.primaryOccupations ?? []).some((o) => o.toLowerCase() === "mangaka"))
      .map((p) =>
        makeEntry(p.image?.large, [p.name?.full, p.name?.native, ...(p.name?.alternative ?? [])]),
      ),
  );

  const match = findBestMatch(normalize(cleaned), entries, getThreshold());
  debug(`staff "${cleaned}" -> searched: ${match ? formatMatch(match) : "not found"}`);
  const image = match?.image ?? "";
  staffCache.set(cleaned, image);
  staffCache.save();
  return image;
}
