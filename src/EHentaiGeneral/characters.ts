import type { MangaInfoPerson } from "@paperback/types";
import type { AniListMedia, AniListStaffNode, CastEntry } from "./models";
import {
  getCharacterImages,
  getFallbackStatus,
  getMaximumCharacters,
  getMaximumSeries,
} from "./utils";

const ANILIST_URL = "https://graphql.anilist.co";
const MATCH_THRESHOLD = 0.85;

// ---------------------------------------------------------------------------
// Normalizzazione e similarità
// ---------------------------------------------------------------------------

/**
 * Porta il testo in una forma canonica:
 * - minuscolo, senza accenti/macron (NFD + rimozione dei segni diacritici)
 * - solo [a-z0-9] e spazi singoli
 * - vocali lunghe del romaji unificate (ou/oo -> o, uu -> u)
 *
 * Normalizzando entrambi i lati allo stesso modo non serve più generare
 * varianti e confrontarle tutte tra loro (prima era O(n*m) per coppia).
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

/** Punteggio 0..1 tra due stringhe già normalizzate. */
function similarity(q: string, c: string): number {
  if (!q || !c) return 0;
  if (q === c) return 1;

  // "Nome Cognome" vs "Cognome Nome"
  const sortTokens = (s: string) => s.split(" ").sort().join(" ");
  if (sortTokens(q) === sortTokens(c)) return 0.98;

  // Parola singola contenuta nel nome, es. "sinon" in "shino asada sinon"
  if (!q.includes(" ") && c.split(" ").includes(q)) return 0.9;

  // Sottostringa
  if (c.includes(q) || q.includes(c)) return 0.82;

  return 1 - levenshteinDistance(q, c) / Math.max(q.length, c.length);
}

// ---------------------------------------------------------------------------
// AniList
// ---------------------------------------------------------------------------

/** Esegue una query GraphQL; ritorna `null` in caso di qualsiasi errore. */
async function anilistQuery<T>(
  query: string,
  variables: Record<string, unknown>,
): Promise<T | null> {
  try {
    const [response, buffer] = await Application.scheduleRequest({
      url: ANILIST_URL,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });

    if (response.status !== 200) return null;

    const json = JSON.parse(Application.arrayBufferToUTF8String(buffer));
    if (json?.errors?.length) return null;

    return (json?.data as T) ?? null;
  } catch {
    return null;
  }
}

const CHARACTER_QUERY = `
  query ($search: String) {
    Character(search: $search) {
      image { large }
    }
  }
`;

const MEDIA_QUERY = `
  query ($series: String) {
    Page(page: 1, perPage: 20) {
      media(search: $series, sort: SEARCH_MATCH) {
        id
        title { romaji english native }
        characters(perPage: 200, sort: [ROLE, RELEVANCE, FAVOURITES_DESC]) {
          nodes {
            name { full native alternative }
            image { large }
          }
        }
      }
    }
  }
`;

const STAFF_SEARCH_QUERY = `
  query ($search: String) {
    Page(perPage: 5) {
      staff(search: $search, sort: SEARCH_MATCH) {
        name { full native alternative }
        image { large }
        primaryOccupations
        staffMedia(perPage: 5) {
          nodes { title { romaji english native } }
        }
      }
    }
  }
`;

async function fetchFallbackCharacterImage(name: string): Promise<string> {
  const data = await anilistQuery<{ Character?: { image?: { large?: string } } }>(CHARACTER_QUERY, {
    search: name,
  });
  return data?.Character?.image?.large ?? "";
}

async function fetchMediaBySeries(series: string): Promise<AniListMedia[]> {
  const data = await anilistQuery<{ Page?: { media?: AniListMedia[] } }>(MEDIA_QUERY, { series });
  return data?.Page?.media ?? [];
}

/** Scarica tutte le serie in parallelo e rimuove i duplicati. */
async function fetchUniqueMedia(seriesList: string[]): Promise<AniListMedia[]> {
  const lists = await Promise.all(seriesList.map(fetchMediaBySeries));
  const byKey = new Map<string, AniListMedia>();

  for (const media of lists.flat()) {
    const key = media.id
      ? String(media.id)
      : `${media.title?.romaji ?? ""}_${media.title?.english ?? ""}`;
    if (!byKey.has(key)) byKey.set(key, media);
  }
  return Array.from(byKey.values());
}

// ---------------------------------------------------------------------------
// Matching nel cast
// ---------------------------------------------------------------------------

/** Prepara il cast una volta sola (nomi normalizzati, solo chi ha un'immagine). */
function buildCastIndex(media: AniListMedia): CastEntry[] {
  return (media.characters?.nodes ?? []).flatMap((char) => {
    const image = char?.image?.large;
    if (!image) return [];

    const names = [char.name?.full, char.name?.native, ...(char.name?.alternative ?? [])]
      .filter((n): n is string => !!n)
      .map(normalize)
      .filter(Boolean);

    return names.length > 0 ? [{ image, names }] : [];
  });
}

/** Ritorna l'immagine del miglior match nel cast, oppure "" se sotto soglia. */
function findImageInCast(target: string, cast: CastEntry[]): string {
  let bestScore = 0;
  let bestImage = "";

  for (const entry of cast) {
    for (const name of entry.names) {
      const score = similarity(target, name);
      if (score > bestScore) {
        bestScore = score;
        bestImage = entry.image;
      }
    }
  }
  return bestScore >= MATCH_THRESHOLD ? bestImage : "";
}

/** Prima serie (in ordine di rilevanza) che contiene un match valido. */
function findImageInCasts(target: string, casts: CastEntry[][]): string {
  for (const cast of casts) {
    const image = findImageInCast(target, cast);
    if (image) return image;
  }
  return "";
}

// ---------------------------------------------------------------------------
// API pubblica
// ---------------------------------------------------------------------------

export async function resolveCharactersBySeriesFirst(
  characterNames: string[],
  seriesArray: string[],
): Promise<MangaInfoPerson[]> {
  const characters = (characterNames ?? []).map((n) => n.trim()).filter(Boolean);
  if (characters.length === 0) return [];

  const seriesList = Array.from(
    new Set(
      (seriesArray ?? [])
        .map((s) => s.split("|")[0].trim())
        .filter((s) => s && s.toLowerCase() !== "original"),
    ),
  );

  // Le impostazioni vengono lette a ogni chiamata (non all'import del modulo),
  // così le modifiche dell'utente hanno effetto subito.
  const limitsExceeded =
    characters.length > getMaximumCharacters() || seriesList.length > getMaximumSeries();

  if (limitsExceeded || !getCharacterImages()) {
    return characters.map((title) => ({ title, imageUrl: "" }));
  }

  const allowFallback = getFallbackStatus();
  const mediaList = await fetchUniqueMedia(seriesList);
  const casts = mediaList.map(buildCastIndex);

  return Promise.all(
    characters.map(async (title) => {
      let imageUrl = findImageInCasts(normalize(title), casts);

      if (!imageUrl && allowFallback) {
        imageUrl = await fetchFallbackCharacterImage(title);
      }
      return { title, imageUrl };
    }),
  );
}

const STAFF_MATCH_THRESHOLD = 0.8;

/**
 * Cerca un membro dello staff per nome. Se passi `seriesList`, chi ha
 * lavorato a una di quelle serie riceve un piccolo bonus nel punteggio.
 */
export async function fetchStaffImage(name: string, seriesList: string[] = []): Promise<string> {
  const cleaned = name.trim();
  if (!cleaned || !getCharacterImages()) return "";
  const data = await anilistQuery<{ Page?: { staff?: AniListStaffNode[] } }>(STAFF_SEARCH_QUERY, {
    search: cleaned,
  });

  const target = normalize(cleaned);
  const normalizedSeries = seriesList.map(normalize);
  let bestScore = 0;
  let bestImage = "";

  for (const person of data?.Page?.staff ?? []) {
    const isMangaka = (person.primaryOccupations ?? []).some((o) => o.toLowerCase() === "mangaka");
    if (!isMangaka) continue;
    const image = person.image?.large;
    if (!image) continue;

    const names = [person.name?.full, person.name?.native, ...(person.name?.alternative ?? [])]
      .filter((n): n is string => !!n)
      .map(normalize)
      .filter(Boolean);

    let score = Math.max(0, ...names.map((n) => similarity(target, n)));

    if (score > 0 && normalizedSeries.length > 0) {
      const titles = (person.staffMedia?.nodes ?? [])
        .flatMap((m) => [m.title?.romaji, m.title?.english, m.title?.native])
        .filter((t): t is string => !!t)
        .map(normalize);

      if (normalizedSeries.some((s) => titles.some((t) => similarity(s, t) >= 0.85))) {
        score += 0.1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestImage = image;
    }
  }

  return bestScore >= STAFF_MATCH_THRESHOLD ? bestImage : "";
}
