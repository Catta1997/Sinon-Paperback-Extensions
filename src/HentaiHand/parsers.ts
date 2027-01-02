import {
  ContentRating,
  type MangaInfo,
  type SearchResultItem,
  type Tag,
  type TagSection,
} from "@paperback/types";
import type { GetMangaInfo, JSONSearch, MangaDetails } from "./models";

export function parseChapterDetails(body: string): { mangaId: string; pages: string[] } {
  const json = JSON.parse(body) as GetMangaInfo;
  return { mangaId: json.comic.slug, pages: json.images.map((image) => image.source_url) };
}

export function parseMangaDetails(body: string): MangaInfo {
  const manga = JSON.parse(body) as MangaDetails;
  if (!manga.title) throw new Error("No title found on the details page");
  const term_ids = manga.category;
  const genre_ids = manga.tags;
  const genreArray: Tag[] = genre_ids.map((genre) => ({
    id: genre.id.toString(),
    title: genre.name,
  }));
  const themeArray: Tag[] = [
    {
      id: term_ids.id.toString(),
      title: term_ids.name,
    },
  ];
  const tags: TagSection[] = [
    {
      title: "tags",
      tags: genreArray,
      id: "tags",
    },
    {
      title: "category",
      tags: themeArray,
      id: "category",
    },
  ];
  const mangaInfo: MangaInfo = {
    thumbnailUrl: manga.image_url ?? "",
    synopsis: "",
    primaryTitle: manga.title,
    secondaryTitles: [manga.alternative_title],
    contentRating: ContentRating.ADULT,
    bannerUrl: manga.image_url ?? "",
    tagGroups: tags,
  };
  return mangaInfo;
}

export function parseSearchResults(body: string): SearchResultItem[] {
  return (JSON.parse(body) as JSONSearch).data.map((item) => ({
    mangaId: item.slug,
    title: item.title,
    imageUrl: item.image_url ?? "",
    contentRating: ContentRating.ADULT,
  }));
}
