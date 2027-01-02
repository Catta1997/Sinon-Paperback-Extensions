import { ContentRating, type DiscoverSectionItem, type SearchResultItem } from "@paperback/types";
import { load } from "cheerio";
import { fixVoidElements } from "../novelUtils";
import type {
  ChapterItem,
  ChapterResponse,
  FilterType,
  GenresList,
  ListResponse,
  NovelInfo,
  PopularNovel,
  SearchResponse,
  SectionResponse,
} from "./models";

const toContentRating = (adult: boolean | null | undefined) =>
  adult === true ? ContentRating.ADULT : ContentRating.EVERYONE;

export function parseNextData(html: string): NovelInfo {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/);
  if (!match) throw new Error("__NEXT_DATA__ not found");
  return JSON.parse(match[1]) as NovelInfo;
}

export function parseDescription(summary?: string): string {
  if (!summary) return "";
  const $ = load(`<div>${summary}</div>`);
  $("br").replaceWith("\n");
  $("p").before("\n").after("\n");
  return $("div").text().trim();
}

export function parseSearchResults(body: string): {
  items: SearchResultItem[];
  hasNextPage: boolean;
} {
  const { data } = JSON.parse(body) as SearchResponse;
  const items = data.items.map((item) => ({
    mangaId: item.url.replace(/^\//, ""),
    title: item.name,
    imageUrl: item.cover,
    contentRating: ContentRating.EVERYONE,
  }));
  return { items, hasNextPage: data.pagination.has_next };
}

export function parseTrending(body: string): DiscoverSectionItem[] {
  const { data } = JSON.parse(body) as SectionResponse<PopularNovel>;
  return data.items.map((novel) => ({
    type: "featuredCarouselItem",
    mangaId: novel.url.replace(/^\//, ""),
    imageUrl: novel.cover,
    title: novel.name,
    infoItems: [{ symbol: "star", text: novel.rating.toString() }],
    contentRating: toContentRating(novel.isAdult),
  }));
}

export function parseList(
  body: string,
  showChapter: boolean,
): { items: DiscoverSectionItem[]; hasNextPage: boolean } {
  const { data } = JSON.parse(body) as ListResponse;
  const items: DiscoverSectionItem[] = data.items.map((novel) => {
    const chapter = novel.latest_chapters?.[0]?.number;
    return {
      type: "simpleCarouselItem",
      mangaId: novel.url.replace(/^\//, ""),
      imageUrl: novel.cover,
      title: novel.name,
      subtitle: showChapter && chapter !== undefined ? `Chapter ${chapter}` : undefined,
      contentRating: toContentRating(novel.is_adult),
    };
  });
  return { items, hasNextPage: data.pagination?.has_next ?? false };
}

export function parseChapters(body: string): ChapterItem[] {
  return (JSON.parse(body) as ChapterResponse).data?.chapters ?? [];
}

export function parseChapterContent(body: string): string {
  const $ = load(body);
  return fixVoidElements($.html($(".novel-tts-content")))
    .replaceAll(/\u00a0/g, " ")
    .replaceAll("&nbsp;", " ");
}

export function parseGenres(body: string): FilterType[] {
  const { data } = JSON.parse(body) as GenresList;
  return data.items.map((genre) => ({ id: genre.slug, value: genre.name }));
}
