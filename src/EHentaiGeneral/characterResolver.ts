import type { MangaInfoPerson } from "@paperback/types";
import type { AniListMedia, AniListStaffNode, Entry, Match } from "./models";
import { getCharacterImages, getDebugMode, getFallbackStatus, getThreshold } from "./utils";

const ANILIST_URL = "https://graphql.anilist.co";

/** Set to true to log how every name was resolved (series / fallback / not found). */
const DEBUG = getDebugMode();

// How many aliased queries go into a single POST. Queries with casts are much
// heavier, so groups are smaller to stay under AniList's complexity limit.
// If a group always comes back empty, lower these.
const MEDIA_BATCH_SIZE = 10;
const MEDIA_WITH_CAST_BATCH_SIZE = 3;
const FALLBACK_BATCH_SIZE = 10;

// Internal safety caps (not user-facing): they only protect against huge inputs.
// Items beyond the cap are simply left without an image.
const MAX_SERIES = 30;
const MAX_FALLBACK_CHARACTERS = 100;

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

function debug(message: string): void {
  if (DEBUG) console.log(`[AniList] ${message}`);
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

/**
 * Runs one GraphQL query and returns `data`, or null on any failure.
 * `data` is returned even if `errors` is present, so in a batched query one
 * failing alias doesn't discard the others.
 */
async function anilistQuery<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<T | null> {
  try {
    const [, buffer] = await Application.scheduleRequest({
      url: ANILIST_URL,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });

    const json = JSON.parse(Application.arrayBufferToUTF8String(buffer));
    return (json?.data as T) ?? null;
  } catch {
    return null;
  }
}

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
 * Returns: value -> result of its alias (undefined if that alias failed).
 */
async function fetchBatched<T>(
  values: string[],
  batchSize: number,
  buildField: (variable: string) => string,
): Promise<Map<string, T | undefined>> {
  const results = new Map<string, T | undefined>();

  await Promise.all(
    chunk(values, batchSize).map(async (group) => {
      const declarations = group.map((_, i) => `$v${i}: String`).join(", ");
      const fields = group.map((_, i) => `a${i}: ${buildField(`$v${i}`)}`).join("\n");
      const variables = Object.fromEntries(group.map((value, i) => [`v${i}`, value]));

      const data = await anilistQuery<Record<string, T>>(
        `query (${declarations}) { ${fields} }`,
        variables,
      );
      group.forEach((value, i) => results.set(value, data?.[`a${i}`]));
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
    Array.from(raw, ([name, data]) => [name, data?.media ?? []] as [string, AniListMedia[]]),
  );
}

/**
 * Searches characters by name only (no series context).
 * Uses Page { characters } instead of Character(search:) because the latter
 * returns an HTTP 404 error when nothing matches, while Page returns an empty list.
 * Returns: name -> image ("" if not found).
 */
async function fetchFallbackImages(names: string[]): Promise<Map<string, string>> {
  const raw = await fetchBatched<{ characters?: { image?: { large?: string } }[] }>(
    names,
    FALLBACK_BATCH_SIZE,
    (v) => `Page(perPage: 1) {
      characters(search: ${v}, sort: SEARCH_MATCH) { image { large } }
    }`,
  );

  return new Map(
    Array.from(
      raw,
      ([name, data]) => [name, data?.characters?.[0]?.image?.large ?? ""] as [string, string],
    ),
  );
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

  // Step 1: look inside the casts.
  for (const title of new Set(characters)) {
    const match = findBestMatch(normalize(title), castEntries, threshold);
    if (match) {
      imageByName.set(title, match.image);
      debug(`character "${title}" -> series cast: ${formatMatch(match)}`);
    } else {
      notFoundInSeries.push(title);
    }
  }

  // Step 2: ONE batched fallback for the ones still without an image.
  if (getFallbackStatus() && notFoundInSeries.length > 0) {
    const toSearch = notFoundInSeries.slice(0, MAX_FALLBACK_CHARACTERS);
    const fallback = await fetchFallbackImages(toSearch);

    for (const title of toSearch) {
      const image = fallback.get(title) ?? "";
      if (image) imageByName.set(title, image);
      debug(`character "${title}" -> ${image ? "fallback" : "NOT FOUND"}`);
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
  const seriesToLookup = Array.from(new Set(series.map(toSeriesName).filter(isSearchable))).slice(
    0,
    MAX_SERIES,
  );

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

/**
 * Searches a mangaka by name and returns their image.
 * Only staff with the "Mangaka" primary occupation are considered, which
 * filters out voice actors, animators, etc.
 */
export async function fetchStaffImage(name: string): Promise<string> {
  const cleaned = name.trim();
  if (!cleaned || !getCharacterImages()) return "";

  const data = await anilistQuery<{ Page?: { staff?: AniListStaffNode[] } }>(STAFF_SEARCH_QUERY, {
    search: cleaned,
  });

  const entries = compact(
    (data?.Page?.staff ?? [])
      .filter((p) => (p.primaryOccupations ?? []).some((o) => o.toLowerCase() === "mangaka"))
      .map((p) =>
        makeEntry(p.image?.large, [p.name?.full, p.name?.native, ...(p.name?.alternative ?? [])]),
      ),
  );

  const match = findBestMatch(normalize(cleaned), entries, getThreshold());
  debug(`staff "${cleaned}" -> ${match ? formatMatch(match) : "not found"}`);
  return match?.image ?? "";
}
