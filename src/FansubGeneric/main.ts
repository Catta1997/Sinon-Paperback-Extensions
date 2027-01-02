import {
  BasicRateLimiter,
  CookieStorageInterceptor,
  ContentRating,
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
  type Request,
  URL,
} from "@paperback/types";
import { makeRequest, MainInterceptor } from "./network";
import { FansubGeneralParsers } from "./parsers";
import type { BaseMetadata } from "./models";
import { HttpErrorInterceptor, CloudflareInterceptor } from "paperback-interceptors";
import { basePbConfig } from "./basePbConfig";

export interface FansubGenericParams {
  name: string;
  domain: string;
  contentRating: ContentRating;
  english?: boolean;
}

abstract class FansubGeneral implements ExtensionImpl<typeof basePbConfig> {
  readonly name: string;
  public base_url = "";
  public english = false;
  public defaultContentRating = ContentRating.EVERYONE;
  parser: FansubGeneralParsers;
  mainRateLimiter: BasicRateLimiter;
  mainInterceptor: MainInterceptor;
  httpErrorInterceptor: HttpErrorInterceptor;
  cloudflareInterceptor: CloudflareInterceptor;
  cookieStorageInterceptor: CookieStorageInterceptor;

  protected constructor(params: FansubGenericParams) {
    this.name = params.name;
    this.base_url = params.domain;
    this.defaultContentRating = params.contentRating ?? ContentRating.EVERYONE;
    this.english = params?.english ?? false;
    this.parser = new FansubGeneralParsers();
    // Rate limit: Wait 1 sec after 5 requests
    this.mainRateLimiter = new BasicRateLimiter("main", {
      numberOfRequests: 1,
      bufferInterval: 1,
      ignoreImages: true,
    });
    this.mainInterceptor = new MainInterceptor(this.base_url, "main");
    this.cloudflareInterceptor = new CloudflareInterceptor({ url: this.base_url }, "cloudflare");
    this.httpErrorInterceptor = new HttpErrorInterceptor("httpError");
    this.cookieStorageInterceptor = new CookieStorageInterceptor({
      storage: "stateManager",
    });
  }
  private apiUrl(...components: string[]): string {
    const url = new URL(this.base_url);
    components.forEach((component) => url.addPathComponent(component));
    return url.toString();
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: this.apiUrl("comics", mangaId), method: "GET" });
    return { mangaId, mangaInfo: this.parser.parseMangaDetails(body) };
  }

  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.httpErrorInterceptor.registerInterceptor();
    this.cloudflareInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const body = await makeRequest({ url: this.apiUrl(chapter.chapterId), method: "GET" });
    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: this.parser.parsePages(body),
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const url = this.apiUrl("comics", sourceManga.mangaId);
    const body = await makeRequest({ url, method: "GET" });
    return this.parser.parseChapters(body).map((chapter) => ({ ...chapter, sourceManga }));
  }

  async getDiscoverSectionItems(
    _section: DiscoverSection,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const body = await makeRequest({ url: this.apiUrl("comics"), method: "GET" });
    return this.parser.parseSectionHome(body);
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const discover_section: DiscoverSection[] = [];
    discover_section.push({
      id: "section",
      title: this.english ? "Trends" : "Tendenze",
      subtitle: "",
      type: DiscoverSectionType.chapterUpdates,
    });
    return discover_section;
  }
  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    for (const cookie of cookies) {
      if (
        cookie.name.startsWith("cf") ||
        cookie.name.startsWith("_cf") ||
        cookie.name.startsWith("__cf")
      ) {
        this.cookieStorageInterceptor.setCookie(cookie);
      }
    }
  }
  async getSearchResults(
    query: SearchQuery<BaseMetadata>,
  ): Promise<PagedResults<SearchResultItem>> {
    const path = query.title.length > 0 ? "search" : "comics";
    const body = await makeRequest({ url: this.apiUrl(path, query.title), method: "GET" });
    return this.parser.parseSearchResults(body);
  }
}

export default FansubGeneral;
