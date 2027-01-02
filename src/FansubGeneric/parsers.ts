import {
  type Chapter,
  ContentRating,
  type DiscoverSectionItem,
  type MangaInfo,
  type PagedResults,
  type SearchResultItem,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type {
  ComicDetailResponse,
  ComicListItem,
  ComicsListResponse,
  ReadChapterResponse,
} from "./models";

const toContentRating = (adult: number) =>
  adult == 1 ? ContentRating.ADULT : ContentRating.EVERYONE;

export class FansubGeneralParsers {
  parseSearchResults(body: string): PagedResults<SearchResultItem> {
    const json = JSON.parse(body) as ComicsListResponse;
    return {
      items: json.comics.map((comic: ComicListItem) => ({
        mangaId: comic.slug,
        title: comic.title,
        imageUrl: comic.thumbnail,
        contentRating: toContentRating(comic.adult),
      })),
    };
  }

  parseMangaDetails(body: string): MangaInfo {
    const { comic } = JSON.parse(body) as ComicDetailResponse;
    const genres: Tag[] = comic.genres.map((tag) => ({
      id: tag.slug,
      title: tag.name,
    }));
    const tagSection: TagSection[] = [{ id: "genres", title: "genres", tags: genres }];
    const info: MangaInfo = {
      thumbnailUrl: comic.thumbnail,
      synopsis: comic.description ?? "",
      primaryTitle: comic.title,
      secondaryTitles: comic.alt_titles,
      contentRating: toContentRating(comic.adult),
      status: comic.status ?? "",
      artist: comic.artist ?? "",
      author: comic.author ?? "",
      rating: comic.rating / 10,
      tagGroups: tagSection,
    };
    return info;
  }

  parseChapters(body: string): Omit<Chapter, "sourceManga">[] {
    const { comic } = JSON.parse(body) as ComicDetailResponse;
    return comic.chapters.map((chapter) => ({
      chapterId: chapter.url,
      langCode: chapter.language,
      chapNum: chapter.chapter ?? 0,
      title: chapter.title ?? chapter.full_title ?? "",
      version: chapter.teams[0]?.name ?? "",
      volume: chapter.volume ?? 0,
      publishDate: new Date(chapter.published_on),
    }));
  }

  parseSectionHome(body: string): PagedResults<DiscoverSectionItem> {
    const json = JSON.parse(body) as ComicsListResponse;
    const items: DiscoverSectionItem[] = json.comics.map((manga) => ({
      type: "chapterUpdatesCarouselItem",
      mangaId: manga.slug,
      chapterId: manga.last_chapter.url,
      imageUrl: manga.thumbnail,
      title: manga.title,
      subtitle: manga.last_chapter.title ?? manga.last_chapter.full_title,
      publishDate: new Date(manga.last_chapter.published_on),
      contentRating: toContentRating(manga.adult),
    }));
    return { items: items };
  }

  parsePages(body: string): string[] {
    return (JSON.parse(body) as ReadChapterResponse).chapter.pages;
  }
}
