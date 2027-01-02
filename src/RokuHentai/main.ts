import {
  BasicRateLimiter,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  CookieStorageInterceptor,
  type Request,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
  type ExtensionImpl,
  URL,
} from "@paperback/types";
import { MainInterceptor, makeRequest } from "./network";
import { parseMangaDetails, parseSearchResults } from "./parsers";
import { DOMAIN, type RokuMetadata } from "./models";
import { CloudflareInterceptor, HttpErrorInterceptor } from "paperback-interceptors";
import type basePbConfig from "./pbconfig";

export class RokuHentaiExtension implements ExtensionImpl<typeof basePbConfig> {
  mainRateLimiter = new BasicRateLimiter("main", {
    numberOfRequests: 5,
    bufferInterval: 1,
    ignoreImages: true,
  });
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  mainInterceptor = new MainInterceptor("main");
  cloudflareInterceptor = new CloudflareInterceptor({ url: DOMAIN }, "cloudflare");
  httpErrorInterceptor = new HttpErrorInterceptor("httpError");

  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.cloudflareInterceptor.registerInterceptor();
    this.httpErrorInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    for (const cookie of cookies) {
      if (cookie.name == "cf_clearance") {
        this.cookieStorageInterceptor.setCookie(cookie);
      }
    }
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: `${DOMAIN}${mangaId}`, method: "GET" });
    const thumbnailUrl = `${DOMAIN}_images/cover-thumbnails/${mangaId}.jpg`;
    return { mangaId, mangaInfo: { ...parseMangaDetails(body), thumbnailUrl } };
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const mangaId = chapter.sourceManga.mangaId;
    const count = Number(chapter.sourceManga.mangaInfo.additionalInfo?.pages ?? 0);
    const pages = Array.from(
      { length: count },
      (_, page) => `${DOMAIN}_images/pages/${mangaId}/${page}.jpg`,
    );
    return { id: chapter.chapterId, mangaId, pages };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    return [{ chapterId: sourceManga.mangaId, sourceManga, langCode: "", chapNum: 1 }];
  }

  async getSearchResults(
    query: SearchQuery<{}>,
    metadata: RokuMetadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const search = new URL(`${DOMAIN}_search`);
    if (query.title.length > 0) search.setQueryItem("q", query.title);
    const url = metadata?.page || search.toString();
    const { items, next } = parseSearchResults(await makeRequest({ url, method: "GET" }));
    return { items, metadata: next !== null ? { page: next } : undefined };
  }
}

export const RokuHentai = new RokuHentaiExtension();
