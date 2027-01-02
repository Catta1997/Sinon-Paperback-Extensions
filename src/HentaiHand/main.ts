import {
  BasicRateLimiter,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  CookieStorageInterceptor,
  type ExtensionImpl,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
  URL,
} from "@paperback/types";
import { MainInterceptor, makeRequest } from "./network";
import { parseChapterDetails, parseMangaDetails, parseSearchResults } from "./parsers";
import { DOMAIN } from "./models";
import { CloudflareInterceptor, HttpErrorInterceptor } from "paperback-interceptors";
import type basePbConfig from "./pbconfig";

export class HentaiHandExtension implements ExtensionImpl<typeof basePbConfig> {
  mainRateLimiter = new BasicRateLimiter("main", {
    numberOfRequests: 5,
    bufferInterval: 1,
    ignoreImages: true,
  });

  mainInterceptor = new MainInterceptor("main");
  cloudFlareInterceptor = new CloudflareInterceptor({ url: DOMAIN }, "cloudflare");
  httpError = new HttpErrorInterceptor("httpCode");
  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.cloudFlareInterceptor.registerInterceptor();
    this.httpError.registerInterceptor();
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

  async getSearchResults(query: SearchQuery<{}>): Promise<PagedResults<SearchResultItem>> {
    const url = new URL(`${DOMAIN}api`).addPathComponent("comics");
    if (query.title.length > 0) url.setQueryItem("q", query.title);
    url.setQueryItem("per_page", "100");
    url.setQueryItem("page", "1");
    const body = await makeRequest({ url: url.toString(), method: "GET" });
    return { items: parseSearchResults(body) };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = new URL(`${DOMAIN}api`).addPathComponent("comics").addPathComponent(mangaId);
    const body = await makeRequest({ url: url.toString(), method: "GET" });
    return { mangaId, mangaInfo: parseMangaDetails(body) };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    return [{ chapterId: sourceManga.mangaId, sourceManga, langCode: "", chapNum: 1 }];
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const url = new URL(`${DOMAIN}api`)
      .addPathComponent("comics")
      .addPathComponent(chapter.chapterId)
      .addPathComponent("images");
    const body = await makeRequest({ url: url.toString(), method: "GET" });
    return { id: chapter.chapterId, ...parseChapterDetails(body) };
  }
}

export const HentaiHand = new HentaiHandExtension();
