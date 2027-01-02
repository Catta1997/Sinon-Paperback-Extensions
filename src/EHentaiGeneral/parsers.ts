import {
  ContentRating,
  type DiscoverSectionItem,
  type MangaInfo,
  type MangaInfoPerson,
  type MangaInfoStaffSection,
  type SearchResultItem,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import * as cheerio from "cheerio";
import { distance } from "fastest-levenshtein";
import { getDefaultMetadata, getHideEmptyFav } from "./forms/settings";
import {
  type AniListLookup,
  type AniListMedia,
  type AniListPerson,
  type AniListResponse,
  type ImageCandidate,
  languageAll,
  type MangaElement,
  site,
} from "./models";

export function capitalLetter(str: string): string {
  return str
    .toLowerCase()
    .split(" ")
    .map((word) => word.charAt(0).toUpperCase() + word.substring(1))
    .join(" ");
}

const getLangFlag = (lang: string) =>
  languageAll.find((language) => language.id === lang)?.flag ?? "";

/** `https://e-hentai.org/g/123/abc/` -> `123/abc/` */
const galleryId = (url: string) => url.replace(`${site.domain}/g/`, "");

const parseTitle = (str: string) =>
  str
    .replaceAll(/(\[.*?]|\(.*?\))/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();

/** Value of the `next=` query param of the "next page" link (#unext), if any. */
const getNextPage = ($: cheerio.CheerioAPI): string | undefined =>
  /next=([^&]+)/.exec($("#unext").attr("href") ?? "")?.[1];

/** Name of a tag id: `ta_character:some_name` -> `some name`. */
const tagName = (tagId: string, namespace: string) =>
  tagId.split(`ta_${namespace}:`)[1]?.replaceAll("_", " ") ?? "";

/** The first image of a gallery page gives the number of images and the first page links. */
export function parseGalleryPage(body: string): { totalImages: number; links: string[] } {
  const $ = cheerio.load(body);

  let totalImages = 0;
  $("#gdd .gdt1").each((_, el) => {
    if ($(el).text().trim() === "Length:") {
      totalImages = parseInt($(el).next(".gdt2").text().trim(), 10) || 0;
    }
  });

  const links: string[] = [];
  $("#gdt a").each((_, el) => {
    const href = $(el).attr("href");
    if (href) links.push(href);
  });

  if (links.length === 0 || totalImages === 0) {
    throw new Error("No pages found on the gallery page");
  }
  return { totalImages, links };
}

/** The galleries of a list page (search, sections, favorites). No table means no results. */
function parseTable($: cheerio.CheerioAPI): MangaElement[] {
  const $table = $("table.itg");
  if ($table.length === 0) return [];
  if (!$table.hasClass("glte")) {
    throw new Error("Table Issue, please open extension settings and click on `Fix Table Issue`");
  }

  const results: MangaElement[] = [];
  $("td.gl1e")
    .parent("tr")
    .each((_, el) => {
      const container = $(el);
      const title = container.find("div.glink").text().trim();
      const url = container.find("a").first().attr("href") ?? "";
      if (!title || !url) throw new Error("No title or link found on a gallery of the list");

      const pages = container
        .find(".gl3e > div")
        .filter((_, div) => $(div).text().trim().endsWith("pages"))
        .first()
        .text()
        .trim();

      // the rating is encoded in the background-position of the star sprite
      const ratingStyle = container.find("div.ir").first().attr("style") ?? "";
      const ratingMatch = /background-position:\s*(-?\d+)px\s+(-?\d+)px/.exec(ratingStyle);
      const rating = ratingMatch
        ? (Number(ratingMatch[1]) + 80) / 16 - (Math.abs(Number(ratingMatch[2])) === 21 ? 0.5 : 0)
        : 0;

      let artist: string | undefined;
      let lang = "";
      const tags: string[] = [];
      const fullTags: string[] = [];
      container.find("td.tc").each((_, td) => {
        const cell = $(td);
        const valueCell = cell.next("td");
        const label = cell.text().trim();

        if (label === "artist:" && artist === undefined) {
          artist = valueCell.find("div").first().text().trim();
        }
        if (label === "language:") {
          valueCell.find("div.gt, div.gtl").each((_, div) => {
            const text = $(div).text().trim();
            if (text && text.toLowerCase() !== "translated") {
              lang += `${lang ? " " : ""}${text} ${getLangFlag(text)}`;
            }
          });
        }
        valueCell.find("[style]").each((_, tag) => {
          const text = $(tag).text().trim();
          if (text) {
            tags.push(text);
            // the title attribute has the namespace: "female:stockings"
            fullTags.push($(tag).attr("title") ?? text);
          }
        });
      });
      if (!lang) lang = `Japanese ${getLangFlag("japanese")}`;

      results.push({
        title,
        image: container.find("img").first().attr("src") ?? "",
        url,
        lang,
        artist: artist ?? "",
        subtitle: capitalLetter([lang, artist].filter(Boolean).join(" | ")),
        pages,
        category: container.find(".gl3e .cn").text().trim(),
        date: container.find("div[id^='posted_']").text().trim(),
        rating,
        tags,
        fullTags,
      });
    });
  return results;
}

/** Lowercase, without accents and punctuation, with the long vowels of romaji unified. */
const normalizeName = (name: string) =>
  name
    .normalize("NFD")
    .toLowerCase()
    .replaceAll(/[\u0300-\u036f]/g, "")
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim()
    .replaceAll(/ou|oo/g, "o")
    .replaceAll("uu", "u");

/** The image of the most similar candidate, or an empty string below the threshold. */
function bestImage(name: string, candidates: ImageCandidate[], threshold: number): string {
  const query = normalizeName(name);
  const sortWords = (text: string) => text.split(" ").sort().join(" ");
  let best = { image: "", score: 0 };

  for (const candidate of candidates) {
    for (const raw of candidate.names) {
      const other = normalizeName(raw ?? "");
      if (!query || !other) continue;

      let score: number;
      if (query === other) score = 1;
      else if (sortWords(query) === sortWords(other)) score = 0.98;
      else if (!query.includes(" ") && other.split(" ").includes(query)) score = 0.9;
      // only whole words, so that short names do not match inside longer words
      else if (` ${other} `.includes(` ${query} `) || ` ${query} `.includes(` ${other} `))
        score = 0.82;
      else score = 1 - distance(query, other) / Math.max(query.length, other.length);

      if (score > best.score) best = { image: candidate.image, score };
    }
  }
  return best.score >= threshold ? best.image : "";
}

const toCandidate = (person: AniListPerson): ImageCandidate => ({
  image: person.image?.large ?? "",
  names: [person.name?.full, ...(person.name?.alternative ?? [])],
});

function parseDate(input: string) {
  if (!input) return "";
  const [date, time] = input.split(" ");
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year} ${time}`;
}

export class Parser {
  /**
   * A series cover is kept only if one of `characters` is in the cast of that media, as the title
   * alone can match an unrelated work (such as a game with the name of an anime).
   * `bodies[n]` answers the lookups of the n-th batch, with the aliases `a0`, `a1`...
   * Returns `kind:name` -> image url, empty when nothing matches. Unanswered lookups are left out.
   */
  parseAniListImages(
    bodies: string[],
    batches: AniListLookup[][],
    characters: string[],
    threshold: number,
  ): Map<string, string> {
    const images = new Map<string, string>();
    const cast: AniListMedia[] = [];

    bodies.forEach((body, batch) => {
      const { data } = JSON.parse(body) as AniListResponse;
      if (!data) throw new Error("AniList returned no data");

      batches[batch].forEach(({ kind, name }, i) => {
        const result = data[`a${i}`];
        if (!result) return;

        let candidates: ImageCandidate[];
        if (kind === "series") {
          cast.push(...(result.media ?? []));
          const confirmed = (result.media ?? []).filter((media) => {
            const mediaCast = (media.characters?.nodes ?? []).map(toCandidate);
            // any non-empty image: here only the name of the character matters
            const names = mediaCast.map((person) => ({ ...person, image: "found" }));
            return characters.some((character) => bestImage(character, names, threshold));
          });
          candidates = confirmed.map((media) => ({
            image: media.coverImage?.large ?? "",
            names: [media.title?.english, media.title?.romaji],
          }));
        } else if (kind === "artist") {
          candidates = (result.staff ?? [])
            .filter((staff) => staff.primaryOccupations?.includes("Mangaka"))
            .map(toCandidate);
        } else {
          candidates = (result.characters ?? []).map(toCandidate);
        }
        const found = candidates.filter((candidate) => candidate.image);
        images.set(`${kind}:${name}`, bestImage(name, found, threshold));
      });
    });

    // a character of one of the series is more reliable than a search by name only
    const castCandidates = cast
      .flatMap((media) => media.characters?.nodes ?? [])
      .map(toCandidate)
      .filter((candidate) => candidate.image);
    for (const name of characters) {
      // characters already cached are only needed to confirm the series
      const image = bestImage(name, castCandidates, threshold);
      if (image) images.set(`character:${name}`, image);
    }
    return images;
  }

  parseSearchResults(body: string): { items: SearchResultItem[]; nextPage?: string } {
    const $ = cheerio.load(body);
    const items = parseTable($).map((item) => ({
      mangaId: galleryId(item.url),
      title: parseTitle(item.title),
      imageUrl: item.image,
      subtitle: item.subtitle,
      contentRating: ContentRating.ADULT,
    }));
    return { items, nextPage: getNextPage($) };
  }

  parseDiscoverItems(
    body: string,
    sectionId: string,
  ): { items: DiscoverSectionItem[]; nextPage?: string } {
    const $ = cheerio.load(body);
    const items: DiscoverSectionItem[] = parseTable($).map((item) => ({
      type: "featuredCarouselItem",
      mangaId: galleryId(item.url),
      title: parseTitle(item.title),
      supertitle: item.category,
      summary:
        sectionId === "Watched"
          ? `Language: ${capitalLetter(item.lang)}\nWatched Tags: ${item.tags.map((tag) => capitalLetter(tag)).join(", ")}`
          : `Language: ${capitalLetter(item.lang)}${item.artist.length > 0 ? `\nArtist: ${capitalLetter(item.artist)}` : ""}\nDate: ${parseDate(item.date)}`,
      infoItems: [
        { symbol: "star.fill", text: String(item.rating) },
        { symbol: "book.pages", text: item.pages },
      ],
      imageUrl: item.image,
      contentRating: ContentRating.ADULT,
    }));
    return { items, nextPage: getNextPage($) };
  }

  /** The favorite categories of the account (`favorites.php`). */
  parseFavoriteCategories(body: string): { id: string; title: string; number: number }[] {
    const $ = cheerio.load(body);
    return $("div.fp")
      .filter((_, el) => $(el).children("div").length === 3) // Skip "Show All Favorites"
      .map((_, el) => {
        const $el = $(el);
        const favNumber = Number($el.children("div").eq(0).text().trim());
        return {
          id: $el.attr("onclick")?.match(/'([^']+)'/)?.[1] ?? "",
          title: $el.children("div").eq(2).text().trim(),
          number: isNaN(favNumber) ? 0 : favNumber,
        };
      })
      .get();
  }

  /** The items of the "Favorite" section: one entry per favorite category. */
  parseFavoriteSection(body: string): DiscoverSectionItem[] {
    let favorites = this.parseFavoriteCategories(body);
    if (getHideEmptyFav()) {
      favorites = favorites.filter((favorite) => favorite.number > 0);
    }
    if (favorites.length === 0) {
      throw new Error("All Favourites are empty");
    }
    return favorites.map((favorite) => ({
      type: "genresCarouselItem",
      searchQuery: {
        title: "",
        metadata: getDefaultMetadata(favorite.id),
      },
      name: favorite.title,
      contentRating: ContentRating.ADULT,
    }));
  }

  /** The ids of the newer versions and of the parent of a gallery. */
  parseRelatedGalleries(body: string): { newer: string[]; parent?: string } {
    const $ = cheerio.load(body);
    const id = (href: string | undefined) => href?.split("/g/")[1];
    const newer = $("#gnd a")
      .map((_, a) => id($(a).attr("href")))
      .get()
      .filter(Boolean);
    const parentRow = $("#gdd .gdt1").filter((_, el) => $(el).text().trim() === "Parent:");
    return { newer, parent: id(parentRow.next(".gdt2").find("a").attr("href")) };
  }

  /** `shareUrl` and the related galleries are added by the caller. */
  parseMangaDetails(body: string): MangaInfo {
    const $ = cheerio.load(body);

    const title = $("#gn").text().trim();
    if (!title) throw new Error("No title found on the details page");
    const primaryTitle = parseTitle(title);
    const secondaryTitle = parseTitle($("#gj").text().trim());

    const root = $("#gmid #gd3");
    const category = root.find("#gdc div").first().text().trim();

    let posted = "";
    let pages = 0;
    let favorited = "";
    $("#gdd .gdt1").each((_, el) => {
      const label = $(el).text().trim();
      const value = $(el).next(".gdt2").text().trim();
      if (label === "Posted:") {
        posted = value;
      } else if (label === "Length:") {
        pages = parseInt(value, 10) || 0;
      } else if (label === "Favorited:") {
        favorited = value;
      }
    });

    // the comment of the uploader is the synopsis
    let synopsis = "";
    $("#cdiv.gm div.c1").each((_, el) => {
      if ($(el).find("a[name='ulcomment']").length > 0) {
        const commentHtml = $(el).find("div.c6").html();
        if (commentHtml) {
          const textWithNewlines = commentHtml.replace(/(<br\s*\/?>)+/gi, "\n");
          synopsis = `Uploader Comment:\n${$("<div>").html(textWithNewlines).text().trim()}`;
        }
      }
    });

    const ratingText = $("#rating_label").text().replace("Average:", "").replaceAll(".", "").trim();
    const ratingAverage = parseFloat(ratingText);
    const ratingVotes = parseInt($("#rating_count").text().trim());

    const tagSections: TagSection[] = [];
    const languages: string[] = [];
    const characters: MangaInfoPerson[] = [];
    const artists: MangaInfoPerson[] = [];
    const parody: MangaInfoPerson[] = [];
    let artist = "";
    $("#taglist tr").each((_, el) => {
      const row = $(el);
      const namespace = row.find("td.tc").text().trim().split(":", 1)[0];
      const tags: Tag[] = [];
      row.find('td div[class^="gt"] > a').each((_, a) => {
        const id = $(a).attr("id") ?? "";
        const tagTitle = capitalLetter($(a).text().trim().replaceAll(/\s+/g, " "));
        tags.push({ id, title: tagTitle });

        if (id.includes("ta_artist")) artist = tagTitle;
        if (namespace === "language" && tagTitle && tagTitle !== "Translated") {
          languages.push(`${tagTitle.split("|")[0]} ${getLangFlag(tagTitle.toLowerCase())}`);
        }
        const name = capitalLetter(tagName(id, namespace));
        if (name && namespace === "character") characters.push({ title: name, imageUrl: "" });
        if (name && namespace === "artist") artists.push({ title: name, imageUrl: "" });
        if (name && namespace === "parody" && name.toLowerCase() !== "original") {
          parody.push({ title: name, imageUrl: "" });
        }
      });
      if (namespace !== "artist" && namespace !== "language") {
        tagSections.push({ id: namespace, title: capitalLetter(namespace), tags });
      }
    });
    const extras: MangaInfoStaffSection[] = [
      {
        type: "staff",
        id: "character",
        title: "Characters",
        items: characters.map((c) => ({ id: c.title, staff: c })),
      },
      {
        type: "staff",
        id: "artist",
        title: "Artists",
        items: artists.map((c) => ({ id: c.title, staff: c })),
      },
      {
        type: "staff",
        id: "parody",
        title: "Parody",
        items: parody.map((c) => ({ id: c.title, staff: c })),
      },
    ];

    return {
      thumbnailUrl: /url\(([^)]+)\)/.exec($("#gd1 > div").attr("style") ?? "")?.[1] ?? "",
      synopsis,
      artist: capitalLetter(artist),
      rating: (Number.isNaN(ratingAverage) ? 0 : ratingAverage) / 500,
      secondaryTitles: secondaryTitle ? [secondaryTitle] : [],
      primaryTitle,
      contentRating: ContentRating.ADULT,
      tagGroups: tagSections,
      extras,
      additionalInfo: {
        "#title": primaryTitle.split("| ")[1] ?? "",
        Pages: pages.toString(),
        "#language": languages.join(" | "),
        "#upload": posted,
        Category: category,
        Favorite: favorited.replaceAll("times", ""),
        Votes: (Number.isNaN(ratingVotes) ? 0 : ratingVotes).toString(),
      },
    };
  }

  /** The galleries of a favorite category: every row already has all the data we need. */
  parseFavoriteList(body: string): { items: SourceManga[]; nextPage?: string } {
    const $ = cheerio.load(body);
    const items = parseTable($).map((item) => {
      const mangaId = galleryId(item.url);
      const tagSections: TagSection[] = [];
      const tagsByNamespace = new Map<string, Tag[]>();
      const characters: MangaInfoPerson[] = [];
      const artists: MangaInfoPerson[] = [];
      for (const rawTag of item.fullTags) {
        const hasNamespace = rawTag.includes(":");
        const namespace = hasNamespace ? rawTag.split(":")[0] : "other";
        const name = hasNamespace ? rawTag.slice(namespace.length + 1) : rawTag;
        if (namespace === "artist") artists.push({ title: capitalLetter(name), imageUrl: "" });
        if (namespace === "artist" || namespace === "language") continue;
        if (namespace === "character")
          characters.push({ title: capitalLetter(name), imageUrl: "" });
        const tag: Tag = { id: `ta_${rawTag.replaceAll(" ", "_")}`, title: capitalLetter(name) };
        tagsByNamespace.set(namespace, [...(tagsByNamespace.get(namespace) ?? []), tag]);
      }
      tagsByNamespace.forEach((tags, namespace) => {
        tagSections.push({ id: namespace, title: capitalLetter(namespace), tags });
      });

      const primaryTitle = parseTitle(item.title);
      return {
        mangaId,
        mangaInfo: {
          thumbnailUrl: item.image,
          synopsis: "",
          artist: capitalLetter(item.artist),
          rating: item.rating / 5,
          secondaryTitles: [],
          primaryTitle: primaryTitle,
          contentRating: ContentRating.ADULT,
          extras: [
            {
              type: "staff",
              id: "character",
              title: "Characters",
              items: characters.map((c) => ({ id: c.title, staff: c })),
            },
            {
              type: "staff",
              id: "artist",
              title: "Artists",
              items: artists.map((c) => ({ id: c.title, staff: c })),
            },
          ],
          tagGroups: tagSections,
          additionalInfo: {
            "#title": primaryTitle.split("| ")[1] ?? "",
            Pages: (parseInt(item.pages.replaceAll(",", ""), 10) || 0).toString(),
            "#language": item.lang,
            "#upload": item.date,
            Category: item.category,
          },
          shareUrl: `${site.domain}/g/${mangaId}`,
        },
      } satisfies SourceManga;
    });
    return { items, nextPage: getNextPage($) };
  }
}
