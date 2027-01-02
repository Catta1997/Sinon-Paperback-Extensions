import {
  type Chapter,
  ContentRating,
  type DiscoverSectionItem,
  type MangaInfo,
  type SearchResultItem,
} from "@paperback/types";
import { fixVoidElements } from "../novelUtils";
import type {
  ChapterList,
  ChapterPages,
  ElementInfo,
  NovelContent,
  SearchResult,
  Trending,
} from "./models";

export function parseMangaDetails(body: string): MangaInfo {
  const manga = JSON.parse(body) as ElementInfo;
  if (!manga.title) throw new Error("No title found on the details page");
  const info: MangaInfo = {
    thumbnailUrl: manga.thumbnail,
    synopsis: Application.decodeHTMLEntities(manga.description).replace(/<[^>]*>/g, ""),
    primaryTitle: manga.title,
    secondaryTitles: [manga.alternative_names],
    contentRating: ContentRating.ADULT,
    contentType: manga.series_type === "Comic" ? "comic" : "novel",
    status: manga.status,
    artist: manga.studio,
    author: manga.author,
    rating: manga.rating / 5,
    additionalInfo: { id: manga.id.toString() },
    tagGroups: [
      {
        id: "genres",
        title: "genres",
        tags: manga.tags.map((tag) => ({
          title: tag.name,
          id: tag.id.toString(),
        })),
      },
    ],
  };
  return info;
}

export function parseSectionItems(body: string): {
  items: DiscoverSectionItem[];
  lastPage: number;
} {
  const section = JSON.parse(body) as SearchResult;
  const sections: DiscoverSectionItem[] = section.data.map((element) => ({
    type: "featuredCarouselItem",
    mangaId: `${element.series_slug}`,
    imageUrl: element.thumbnail,
    title: element.title,
    infoItems: [
      {
        symbol: "star.fill",
        text: ((Math.round((element.rating ?? 0) * 100) / 100) * 2).toString(),
      },
      { symbol: "book.fill", text: element.status?.toString() ?? "" },
    ],
    summary: Application.decodeHTMLEntities(element.description).replace(/<[^>]*>/g, ""),
    contentRating: ContentRating.ADULT,
  }));
  return { items: sections, lastPage: section.meta.last_page };
}

export function parseTrending(body: string): DiscoverSectionItem[] {
  const section = JSON.parse(body) as Trending[];
  const sections: DiscoverSectionItem[] = section.map((element) => ({
    type: "prominentCarouselItem",
    mangaId: `${element.series_slug}`,
    imageUrl: element.thumbnail,
    title: element.title,
    summary: Application.decodeHTMLEntities(element.description).replace(/<[^>]*>/g, ""),
    contentRating: ContentRating.ADULT,
  }));
  return sections;
}

export function parseChapters(body: string): Omit<Chapter, "sourceManga">[] {
  const chapters = JSON.parse(body) as ChapterList;
  const chapterList: Omit<Chapter, "sourceManga">[] = [];
  chapters.data.forEach((chapter, index) => {
    if (chapter.price === 0) {
      const number = Number(chapter.chapter_name.split(" ")[1]);
      chapterList.push({
        chapterId: chapter.chapter_slug,
        chapNum: Number.isNaN(number) ? index : number,
        volume: 0,
        sortingIndex: Number.isNaN(number) ? index : number,
        title: chapter.chapter_title,
        langCode: "en",
        creationDate: new Date(chapter.created_at),
        publishDate: new Date(chapter.created_at),
      });
    }
  });
  return chapterList;
}

export function parseNovel(body: string): string {
  const { chapter } = JSON.parse(body) as NovelContent;
  return fixVoidElements(chapter.chapter_content)
    .replaceAll(/\u00a0/g, " ")
    .replaceAll("&nbsp;", " ");
}

export function parsePages(body: string): string[] {
  return (JSON.parse(body) as ChapterPages).chapter.chapter_data.images;
}

export function parseSearchResults(body: string): {
  items: SearchResultItem[];
  lastPage: number;
} {
  const manga = JSON.parse(body) as SearchResult;
  const items = manga.data.map((item) => ({
    mangaId: item.series_slug,
    title: item.title,
    subtitle: `★ ${(Math.round((item.rating ?? 0) * 100) / 100) * 2}`,
    imageUrl: item.thumbnail,
    contentRating: ContentRating.ADULT,
  }));
  return { items, lastPage: manga.meta.last_page };
}
