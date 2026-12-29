import {
  type AdvancedSearchForm,
  type BasicRateLimiter,
  type Chapter,
  type ChapterDetails,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Form,
  type ManagedCollection,
  type ManagedCollectionChange,
  type ManagedCollectionChangeFailure,
  type ManagedCollectionItems,
  type PagedResults,
  type PaperbackInterceptor,
  type Request,
  type Response,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
  URL,
} from "@paperback/types";
import { basePbConfig } from "./config";
import EHentaiAdvancedSearchForm from "./forms/search";
import {
  getAutoTableFix,
  getDefaultMetadata,
  getRateLimit,
  sections,
  SettingsForm,
} from "./forms/settings";
import { type Metadata, type SearchMetadata, site } from "./models";
import {
  clearGalleryCache,
  fixTable,
  galleryUrl,
  ImageURLInterceptor,
  loginManager,
  MainInterceptor,
  makeRequest,
  primeGalleryCache,
  rateLimiter,
  searchUrl,
  sectionUrl,
} from "./network";
import { Parser, parseGalleryPage } from "./parsers";

/** Shared implementation of E-Hentai and ExHentai: each website passes its own domain. */
export class EHentaiGeneralExtension implements ExtensionImpl<typeof basePbConfig> {
  mainInterceptor: PaperbackInterceptor;
  imageInterceptor = new ImageURLInterceptor("image");
  rateLimiter: BasicRateLimiter;
  parser: Parser;

  protected constructor(
    domain: string,
    requireLogIn: boolean,
    custom: {
      interceptor?: PaperbackInterceptor;
      rateLimiter?: BasicRateLimiter;
      parser?: Parser;
    } = {},
  ) {
    site.domain = domain;
    site.requireLogin = requireLogIn;
    this.mainInterceptor = custom.interceptor ?? new MainInterceptor("main");
    this.rateLimiter = custom.rateLimiter ?? rateLimiter;
    this.parser = custom.parser ?? new Parser();
  }

  async getSettingsForm(): Promise<Form> {
    return new SettingsForm(await Application.getDefaultUserAgent());
  }

  private requireLogin(): void {
    if (!loginManager.isLoggedIn()) {
      throw new Error("This Section is only available with Log-In");
    }
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return sections.getFilteredSections();
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    if (section.id === "Favorite") {
      this.requireLogin();
      const body = await makeRequest({ url: `${site.domain}/favorites.php`, method: "GET" });
      return { items: this.parser.parseFavoriteSection(body) };
    }

    const paths: Record<string, string> = { Featured: "", Popular: "popular", Watched: "watched" };
    const path = paths[section.id];
    if (path === undefined) return { items: [] };

    if (section.id === "Watched") {
      this.requireLogin();
      // the website needs the tags page to be visited before it lists the watched galleries
      if (!metadata?.page) await makeRequest({ url: `${site.domain}/mytags`, method: "GET" });
    }

    const body = await makeRequest({ url: sectionUrl(path, metadata?.page), method: "GET" });
    const { items, nextPage } = this.parser.parseDiscoverItems(body, section.id);
    return { items, metadata: nextPage ? { page: nextPage } : undefined };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const body = await makeRequest({ url: galleryUrl(mangaId), method: "GET" });
    return {
      mangaId,
      mangaInfo: { ...(await this.parser.parseMangaDetails(body)), shareUrl: galleryUrl(mangaId) },
    };
  }

  async getAdvancedSearchForm(
    searchQuery: SearchQuery<SearchMetadata>,
  ): Promise<AdvancedSearchForm> {
    return new EHentaiAdvancedSearchForm(searchQuery);
  }

  async getSearchResults(
    query: SearchQuery<SearchMetadata>,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const searchMetadata = query.metadata ?? getDefaultMetadata();
    const url = searchMetadata.favoriteID?.length
      ? `${searchMetadata.favoriteID}&next=${metadata?.page ?? ""}`
      : searchUrl(query.title, searchMetadata, metadata?.page);

    const body = await makeRequest({ url, method: "GET" });
    const { items, nextPage } = this.parser.parseSearchResults(body);
    return { items, metadata: items.length > 0 && nextPage ? { page: nextPage } : undefined };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    // a gallery is a single chapter: everything comes from the details of the manga
    const info = sourceManga.mangaInfo?.additionalInfo;
    return [
      {
        chapterId: sourceManga.mangaId,
        title: info?.["#title"] ?? undefined,
        sourceManga,
        chapNum: 1,
        volume: 0,
        langCode: info?.["#language"] ?? "",
        publishDate: info?.["#upload"]
          ? new Date(info["#upload"].replaceAll(" ", "T"))
          : new Date(),
      },
    ];
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const baseUrl = galleryUrl(chapter.chapterId);
    const body = await makeRequest({ url: baseUrl, method: "GET" });
    const { totalImages, links } = parseGalleryPage(body);

    // Only the first gallery page is loaded now. Every page is a placeholder link (gallery page
    // and position), which the image interceptor turns into the real link when it is requested.
    clearGalleryCache();
    primeGalleryCache(baseUrl, 0, links);
    const pages = Array.from({ length: totalImages }, (_, i) =>
      new URL(baseUrl)
        .setQueryItem("p", String(Math.floor(i / links.length)))
        .setQueryItem("i", String(i % links.length))
        .toString(),
    );

    return { id: chapter.chapterId, mangaId: chapter.chapterId, pages };
  }

  async applyManagedCollectionChanges(
    changes: ManagedCollectionChange[],
  ): Promise<ManagedCollectionChangeFailure[]> {
    const failures: ManagedCollectionChangeFailure[] = [];

    await Promise.all(
      changes.map(async (change) => {
        const changeId = change.sourceManga.mangaId;
        if (change.type !== "add" && change.type !== "move") {
          failures.push({ changeId, reason: `Method “${change.type}” not implemented` });
          return;
        }

        const [gid, token] = changeId.split("/");
        const favcat = change.to.id.split("favcat=")[1];
        try {
          await makeRequest({
            url: `${site.domain}/gallerypopups.php?gid=${gid}&t=${token}&act=addfav`,
            method: "POST",
            body: `favcat=${favcat}&favnote=&apply=Add+to+Favorites&update=1`,
          });
        } catch (error) {
          failures.push({
            changeId,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }),
    );

    if (changes.length > 0 && failures.length === changes.length) {
      throw new Error(`None of the changes were applied: ${failures[0].reason}`);
    }
    return failures;
  }

  async getManagedCollectionItems(
    collections: ManagedCollection[],
  ): Promise<ManagedCollectionItems[]> {
    return Promise.all(
      collections.map(async (collection) => {
        const items: SourceManga[] = [];
        let url = collection.id;
        // every page gives the cursor of the next one, so the pages are loaded one after the other
        while (true) {
          const body = await makeRequest({ url, method: "GET" });
          const page = this.parser.parseFavoriteList(body);
          items.push(...page.items);
          if (!page.nextPage) break;
          url = `${collection.id}&next=${page.nextPage}`;
        }
        return { collectionId: collection.id, items };
      }),
    );
  }

  async getManagedCollections(): Promise<ManagedCollection[]> {
    const body = await makeRequest({ url: `${site.domain}/favorites.php`, method: "GET" });
    return this.parser.parseFavoriteCategories(body).map((favorite) => ({
      id: favorite.id,
      title: favorite.title,
      exclusiveGroup: "favorite",
    }));
  }

  async redirectHandler(proposedRequest: Request, _response: Response) {
    if (/exhentai\.org\/\?poni=/.test(proposedRequest.url)) return undefined;
    return proposedRequest;
  }

  async initialise(): Promise<void> {
    Application.setRedirectHandler(
      Application.Selector(this as EHentaiGeneralExtension, "redirectHandler"),
    );
    this.rateLimiter.options.numberOfRequests = getRateLimit();
    this.rateLimiter.registerInterceptor();
    loginManager.loginCookieStorageInterceptor.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.imageInterceptor.registerInterceptor();
    if (getAutoTableFix()) {
      if (site.requireLogin) {
        if (loginManager.isLoggedIn()) {
          await fixTable();
        }
      } else {
        await fixTable();
      }
    }
  }
}
