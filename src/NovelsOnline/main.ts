import {
  type Chapter,
  type ChapterDetails,
  type DiscoverSection,
  type DiscoverSectionItem,
  DiscoverSectionType,
  type ExtensionImpl,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
} from "@paperback/types";

import {
  parseChapterContent,
  parseChapters,
  parseMangaDetails,
  parsePopular,
  parseSearchResults,
} from "./parsers";
import { BASE_URL, type Metadata, type SearchMetadata } from "./models";
import { CloudflareInterceptor, HttpErrorInterceptor } from "paperback-interceptors";
import { mainRateLimiter, MainInterceptor, makeRequest } from "./network";
import type basePbConfig from "./pbconfig";

export class NovelsOnlineExtension implements ExtensionImpl<typeof basePbConfig> {
  mainInterceptor = new MainInterceptor("main");
  httpInterceptor = new HttpErrorInterceptor("http");
  cloudflareInterceptor = new CloudflareInterceptor({ url: BASE_URL }, "cloudflare");
  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "popular",
        title: "Popular Novels",
        subtitle: "",
        type: DiscoverSectionType.prominentCarousel,
      },
    ];
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata?: Metadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    switch (section.id) {
      case "popular": {
        const page = metadata?.page ?? 1;
        const body = await makeRequest({ url: `${BASE_URL}/top-novel/${page}`, method: "GET" });
        const items = parsePopular(body);
        return { items, metadata: items.length > 0 ? { page: page + 1 } : undefined };
      }
      default:
        return { items: [] };
    }
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: `${BASE_URL}${mangaId}`, method: "GET" });
    return { mangaId, mangaInfo: parseMangaDetails(body) };
  }

  async getSearchResults(
    query: SearchQuery<SearchMetadata>,
  ): Promise<PagedResults<SearchResultItem>> {
    const body = await makeRequest({
      url: `${BASE_URL}/detailed-search`,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `keyword=${encodeURIComponent(query.title)}&search=1`,
    });
    return { items: parseSearchResults(body) };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const url = `${BASE_URL}${sourceManga.mangaId}`;
    const body = await makeRequest({ url, method: "GET" });
    return parseChapters(body).map((chapter) => ({ ...chapter, sourceManga }));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const url = `${BASE_URL}${chapter.chapterId}`;
    const content = parseChapterContent(await makeRequest({ url, method: "GET" }));
    return {
      type: "html",
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      html: `<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body>${content}</body></html>`,
    };
  }

  async initialise(): Promise<void> {
    mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.cloudflareInterceptor.registerInterceptor();
    this.httpInterceptor.registerInterceptor();
  }
}

export const NovelsOnline = new NovelsOnlineExtension();
