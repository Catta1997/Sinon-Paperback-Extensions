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
} from "@paperback/types";
import { APIRequests, MainInterceptor } from "./network";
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
  requestManager: APIRequests;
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
    this.requestManager = new APIRequests(this.base_url);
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
  getMangaDetails(mangaId: string): Promise<SourceManga> {
    return this.parser.parseMangaDetails(mangaId, this);
  }

  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.httpErrorInterceptor.registerInterceptor();
    this.cloudflareInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
  }

  getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    return this.parser.parseChapterDetails(chapter, this);
  }

  getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    return this.parser.parseChapters(sourceManga, this);
  }

  getDiscoverSectionItems(section: DiscoverSection): Promise<PagedResults<DiscoverSectionItem>> {
    return this.parser.parseSectionHome(this, section);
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
    return await this.parser.parseSearchResults(query, this);
  }
}

export default FansubGeneral;
