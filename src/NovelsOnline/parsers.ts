import {
  ContentRating,
  type DiscoverSectionItem,
  type MangaInfo,
  type SearchResultItem,
  type Tag,
} from "@paperback/types";

import { load } from "cheerio";
import { BASE_URL, type ParsedChapter } from "./models";
import { fixVoidElements } from "../novelUtils";

export function parsePopular(body: string): DiscoverSectionItem[] {
  const $ = load(body);
  const items: DiscoverSectionItem[] = [];

  $(".top-novel-block").each((_, el) => {
    const title = $(el).find("h2").text().trim();

    const image = $(el).find(".top-novel-cover img").attr("src") ?? "";

    const mangaId = $(el).find("h2 a").attr("href")?.replace(BASE_URL, "");

    if (!mangaId) return;

    items.push({
      mangaId: mangaId,
      title: title,
      type: "prominentCarouselItem",
      imageUrl: image,
    });
  });

  return items;
}

export function parseSearchResults(body: string): SearchResultItem[] {
  const $ = load(body);
  const items: SearchResultItem[] = [];

  $(".top-novel-block").each((_, el) => {
    const mangaId = $(el).find("h2 a").attr("href")?.replace(BASE_URL, "");

    if (!mangaId) return;

    items.push({
      mangaId,
      title: $(el).find("h2").text().trim(),
      imageUrl: $(el).find(".top-novel-cover img").attr("src") ?? "",
      contentRating: ContentRating.EVERYONE,
    });
  });

  return items;
}

export function parseMangaDetails(body: string): MangaInfo {
  const $ = load(body);
  const manga: MangaInfo = {
    contentRating: ContentRating.EVERYONE,
    contentType: "novel",
    secondaryTitles: [],
    primaryTitle: $("h1").text().trim(),
    thumbnailUrl: $(".novel-cover img").attr("src") ?? "",
    synopsis: "",
    author: "",
    tagGroups: [],
  };
  if (!manga.primaryTitle) throw new Error("No title found on the details page");
  let authors: string[] = [];
  let names: string[] = [];
  let artists: string[] = [];
  let genreTags: Tag[] = [];
  let tagsTags: Tag[] = [];
  $(".novel-detail-item").each((_, el) => {
    const label = $(el).find("h6").text().trim();
    const detail = $(el).find(".novel-detail-body");
    switch (label) {
      case "Description":
        manga.synopsis = detail.text().trim();
        break;
      case "Genre":
        genreTags = detail
          .find("li")
          .map((genreIndex, li) => ({
            title: $(li).text().trim(),
            id: `genre_${genreIndex.toString()}`,
          }))
          .get()
          .filter((genre) => genre.title !== "N/A");
        break;
      case "Tags":
        tagsTags = detail
          .find("li")
          .map((tagIndex, li) => ({
            title: $(li).text().trim(),
            id: `tags_${tagIndex.toString()}`,
          }))
          .get()
          .filter((tag) => tag.title !== "N/A");
        break;
      case "Author(s)":
        authors = detail
          .find("li")
          .map((_, li) => $(li).text().trim())
          .get()
          .filter((name) => name !== "N/A");
        break;
      case "Artist(s)":
        artists = detail
          .find("li")
          .map((_, li) => $(li).text().trim())
          .get()
          .filter((name) => name !== "N/A");
        break;

      case "Status":
        manga.status = detail.text().trim();
        break;

      case "Alternative Names":
        names = detail
          .find("li")
          .map((_, li) => $(li).text().trim())
          .get()
          .filter((name) => name !== "N/A");
        break;
    }
    manga.secondaryTitles = names;
    manga.tagGroups = [
      {
        id: "genres",
        title: "Genre",
        tags: genreTags,
      },
      {
        id: "tags",
        title: "Tags",
        tags: tagsTags,
      },
    ];
    manga.author = [...authors, ...artists].join(",");
  });
  return manga;
}

export function parseChapters(body: string): ParsedChapter[] {
  const $ = load(body);
  const chapters: ParsedChapter[] = [];
  let lastValidChapterNumber = -1;
  let lastValidVolumeNumber = -1;
  $("ul.chapter-chs > li > a").each((i, el) => {
    const url = $(el).attr("href") ?? "";
    const chapterId = url.replace(BASE_URL, "");
    const title = $(el).text().trim();
    const parsed = Number(title.split(" ")[1]);
    const volume = Number(url.match(/\/volume-(\d+)\//)?.[1] ?? 0);
    if (volume > lastValidVolumeNumber) {
      lastValidVolumeNumber = volume;
      lastValidChapterNumber = -1;
    }
    const num = Number.isNaN(parsed) ? lastValidChapterNumber + 1 : parsed;
    lastValidChapterNumber = Math.floor(num);
    chapters.push({
      chapNum: num,
      volume: volume,
      sortingIndex: i,
      langCode: "en",
      chapterId: chapterId ?? "",
      title: title,
    });
  });
  return chapters.reverse();
}

export function parseChapterContent(body: string): string {
  const $ = load(body);
  return fixVoidElements($.html($("#contentall")))
    .replaceAll(/\u00a0/g, " ")
    .replaceAll("&nbsp;", " ");
}
