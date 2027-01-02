import {
  BasicRateLimiter,
  type Chapter,
  type ChapterDetails,
  ContentRating,
  type DiscoverSection,
  type DiscoverSectionItem,
  DiscoverSectionType,
  type ExtensionImpl,
  type PagedResults,
  type SearchQuery,
  type SearchResultItem,
  type SortingOption,
  type SourceManga,
  URL,
} from "@paperback/types";
import { MainInterceptor, makeRequest } from "./network";
import { API, genres, type OmegaScansMetadata, type OmegaScansSearchMetadata } from "./models";
import {
  parseChapters,
  parseMangaDetails,
  parseNovel,
  parsePages,
  parseSearchResults,
  parseSectionItems,
  parseTrending,
} from "./parsers";
import OmegaScansAdvancedSearchForm from "./forms";
import { CloudflareInterceptor, HttpErrorInterceptor } from "paperback-interceptors";
import type basePbConfig from "./pbconfig";

export class OmegaScansExtension implements ExtensionImpl<typeof basePbConfig> {
  async getAdvancedSearchForm(searchQuery: SearchQuery<OmegaScansSearchMetadata>) {
    return new OmegaScansAdvancedSearchForm(searchQuery);
  }
  async getSortingOptions(_query: SearchQuery<OmegaScansSearchMetadata>): Promise<SortingOption[]> {
    return [
      { id: "$", label: "Default" },
      { id: "latest$asc", label: "Latest ↑" },
      { id: "latest$desc", label: "Latest ↓" },
      { id: "day_views$asc", label: "Daily Views ↑" },
      { id: "day_views$desc", label: "Daily Views ↓" },
    ];
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "latestComic",
        title: "Latest Comic",
        type: DiscoverSectionType.featured,
      },
      {
        id: "latestNovel",
        title: "Latest Novel",
        type: DiscoverSectionType.featured,
      },
      {
        id: "genres",
        title: "Genres",
        type: DiscoverSectionType.genres,
      },
      {
        id: "trendingDaily",
        title: "Trending Daily",
        type: DiscoverSectionType.prominentCarousel,
      },
      {
        id: "trendingWeekly",
        title: "Trending Weekly",
        type: DiscoverSectionType.prominentCarousel,
      },
    ];
  }
  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata?: OmegaScansMetadata,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const types: Record<string, string> = { latestComic: "Comic", latestNovel: "Novel" };
    const periods: Record<string, string> = { trendingDaily: "daily", trendingWeekly: "weekly" };

    if (section.id === "genres") {
      return {
        items: genres.map((genre) => ({
          type: "genresCarouselItem",
          name: genre.title,
          searchQuery: { title: "", metadata: { tags_ids: [genre.id] } },
          contentRating: ContentRating.ADULT,
        })),
      };
    }
    if (periods[section.id]) {
      const url = `${API}/trending?type=${periods[section.id]}`;
      return { items: parseTrending(await makeRequest({ url, method: "GET" })) };
    }
    if (!types[section.id]) return { items: [] };

    const page = metadata?.page ?? 1;
    const url = `${API}/query?page=${page}&series_type=${types[section.id]}&perPage=12&adult=true&order=desc&orderBy=latest`;
    const { items, lastPage } = parseSectionItems(await makeRequest({ url, method: "GET" }));
    return { items, metadata: lastPage > page ? { page: page + 1 } : undefined };
  }

  mainRateLimiter = new BasicRateLimiter("main", {
    numberOfRequests: 5,
    bufferInterval: 1,
    ignoreImages: true,
  });
  mainInterceptor = new MainInterceptor("main");
  cloudFlareInterceptor = new CloudflareInterceptor({ url: API }, "cloudflare");
  httpErroreInterceptor = new HttpErrorInterceptor("httpError");
  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.cloudFlareInterceptor.registerInterceptor();
    this.httpErroreInterceptor.registerInterceptor();
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const url = new URL(API).addPathComponent("series").addPathComponent(mangaId);
    const body = await makeRequest({ url: url.toString(), method: "GET" });
    return { mangaId, mangaInfo: parseMangaDetails(body) };
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const { mangaId, mangaInfo } = chapter.sourceManga;
    const url = new URL(API)
      .addPathComponent("chapter")
      .addPathComponent(mangaId)
      .addPathComponent(chapter.chapterId);
    const body = await makeRequest({ url: url.toString(), method: "GET" });
    const id = chapter.chapterId;

    if (mangaInfo.contentType === "comic") return { id, mangaId, pages: parsePages(body) };
    const html = `<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body>${parseNovel(body)}</body></html>`;
    return { type: "html", id, mangaId, html };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const seriesId = sourceManga.mangaInfo.additionalInfo?.id ?? "";
    const url = `${API}/chapter/query?page=1&perPage=10000&series_id=${seriesId}`;
    const body = await makeRequest({ url, method: "GET" });
    return parseChapters(body).map((chapter) => ({ ...chapter, sourceManga }));
  }

  async getSearchResults(
    query: SearchQuery<OmegaScansSearchMetadata>,
    metadata: OmegaScansMetadata | undefined,
    sortingOption: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = metadata?.page ?? 1;
    const [sort, order] = sortingOption.id.split("$");
    const url = new URL(`${API}/query`);
    url.setQueryItem("adult", "true");
    url.setQueryItem("query_string", query.title);
    url.setQueryItem("page", page.toString());
    if (order) url.setQueryItem("order", order);
    if (sort) url.setQueryItem("orderBy", sort);
    const tags = query.metadata?.tags_ids;
    if (tags?.length) url.setQueryItem("tags_ids", `[${tags.join(",")}]`);
    const type = query.metadata?.series_type;
    if (type) url.setQueryItem("series_type", type);

    const body = await makeRequest({ url: url.toString(), method: "GET" });
    const { items, lastPage } = parseSearchResults(body);
    return { items, metadata: lastPage > page ? { page: page + 1 } : undefined };
  }
}

export const OmegaScans = new OmegaScansExtension();
