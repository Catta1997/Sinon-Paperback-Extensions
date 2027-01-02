import {
  type AdvancedSearchForm,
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
import type basePbConfig from "./pbconfig";
import { mainInterceptor, mainRateLimiter, makeRequest } from "./network";
import {
  parseChapterContent,
  parseChapters,
  parseDescription,
  parseGenres,
  parseList,
  parseNextData,
  parseSearchResults,
  parseTrending,
} from "./parsers";
import { API, DOMAIN, type NovelBuddyMetadata, type NovelBuddySearchMetadata } from "./models";
import NovelBuddyAdvancedSearchForm from "./forms";

export class NovelBuddyExtension implements ExtensionImpl<typeof basePbConfig> {
  async getDiscoverSections(): Promise<DiscoverSection[]> {
    return [
      {
        id: "trending",
        title: "Trending Today",
        subtitle: "",
        type: DiscoverSectionType.prominentCarousel,
      },
      {
        id: "trending_week",
        title: "Trending This Week",
        subtitle: "",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "popular_today",
        title: "Popular Updates Today",
        subtitle: "",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "popular_week",
        title: "Popular Updates This Week",
        subtitle: "",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "latest",
        title: "Latest Updates",
        subtitle: "",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "new",
        title: "New Manga",
        subtitle: "",
        type: DiscoverSectionType.simpleCarousel,
      },
    ];
  }
  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: NovelBuddyMetadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const page = metadata?.page ?? 1;
    const lists: Record<string, string> = {
      popular_today: "sort=bookmarks&window=today",
      popular_week: "sort=bookmarks&window=week",
      latest: "sort=latest",
      new: "sort=newest",
    };
    if (section.id === "trending" || section.id === "trending_week") {
      const window = section.id === "trending_week" ? "?window=week" : "";
      const url = `${API}trending/titles${window}`;
      const items = parseTrending(await makeRequest({ url, method: "GET" }));
      return section.id === "trending" ? { items } : this.trendingAsSimple({ items });
    }
    const list = lists[section.id];
    if (!list) return { items: [] };
    const url = `${API}titles/search?${list}&limit=24&page=${page}`;
    const body = await makeRequest({ url, method: "GET" });
    const { items, hasNextPage } = parseList(body, section.id === "latest");
    return { items, metadata: hasNextPage ? { page: page + 1 } : undefined };
  }

  /** Trending This Week shows as a regular row, so its items need the regular row type. */
  private trendingAsSimple(
    results: PagedResults<DiscoverSectionItem>,
  ): PagedResults<DiscoverSectionItem> {
    return {
      items: results.items.map((item) =>
        item.type === "featuredCarouselItem"
          ? {
              type: "simpleCarouselItem",
              mangaId: item.mangaId,
              imageUrl: item.imageUrl,
              title: item.title,
              contentRating: item.contentRating,
            }
          : item,
      ),
    };
  }
  async initialise(): Promise<void> {
    mainRateLimiter.registerInterceptor();
    mainInterceptor.registerInterceptor();
  }

  async getAdvancedSearchForm(
    searchQuery: SearchQuery<NovelBuddySearchMetadata>,
  ): Promise<AdvancedSearchForm> {
    const genres = parseGenres(await makeRequest({ url: `${API}genres`, method: "GET" }));
    return new NovelBuddyAdvancedSearchForm(searchQuery, genres);
  }

  async getSearchResults(
    query: SearchQuery<NovelBuddySearchMetadata>,
    metadata: NovelBuddyMetadata | undefined,
    sortingOption: SortingOption,
  ): Promise<PagedResults<SearchResultItem>> {
    const page = metadata?.page ?? 1;
    const genres = Object.entries(query.metadata?.genres ?? {});
    const included = genres.filter(([, status]) => status === "included").map(([id]) => id);
    const excluded = genres.filter(([, status]) => status === "excluded").map(([id]) => id);

    const url = new URL(`${API}titles/search`);
    if (query.title.length > 1) url.setQueryItem("q", query.title);
    url.setQueryItem("limit", "24");
    url.setQueryItem("page", page.toString());
    if (included.length > 0) url.setQueryItem("genres", included.join(","));
    if (excluded.length > 0) url.setQueryItem("exclude", excluded.join(","));
    url.setQueryItem("status", query.metadata?.status ?? []);
    url.setQueryItem("demographic", query.metadata?.demographic ?? []);
    if (sortingOption.id.length > 0) url.setQueryItem("sort", sortingOption.id);

    const body = await makeRequest({ url: url.toString(), method: "GET" });
    const { items, hasNextPage } = parseSearchResults(body);
    return { items, metadata: hasNextPage ? { page: page + 1 } : undefined };
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const html = await makeRequest({ url: `${DOMAIN}${mangaId}`, method: "GET" });

    const data = parseNextData(html);

    const manga = data.props.pageProps.initialManga;
    const tags = data.props.pageProps.initialManga.genres;
    return {
      mangaId: mangaId,
      mangaInfo: {
        additionalInfo: { id: manga.id, cv: manga.cv.toString() },
        tagGroups: [
          {
            id: "genres",
            title: "Genres",
            tags: tags.map((tag) => ({
              title: tag.name,
              id: tag.slug,
            })),
          },
        ],
        primaryTitle: manga.name,
        thumbnailUrl: manga.cover,
        contentType: "novel",
        author: manga.authors?.map((a) => a.name).join(", "),
        artist: manga.artists?.map((a) => a.name).join(", "),
        synopsis: parseDescription(manga.summary),
        secondaryTitles: [],
        contentRating: ContentRating.EVERYONE,
      },
    };
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const id = sourceManga.mangaInfo.additionalInfo?.id ?? "";
    const cv = sourceManga.mangaInfo.additionalInfo?.cv ?? "";
    const url = `${API}titles/${id}/chapters${cv ? `?cv=${cv}` : ""}`;
    const chapters = parseChapters(await makeRequest({ url, method: "GET" }));
    return chapters
      .map((chapter, index) => ({
        chapterId: chapter.id,
        sourceManga: sourceManga,
        langCode: "en",
        volume: 0,
        chapNum: chapters.length - index,
        additionalInfo: { url: chapter.url },
        title: chapter.name,
        publishDate: chapter.updated_at ? new Date(chapter.updated_at) : undefined,
      }))
      .reverse();
  }
  async getSortingOptions(): Promise<SortingOption[]> {
    return [
      { id: "", label: "Default Order" },
      { id: "latest", label: "Latest Updates" },
      { id: "popular", label: "Most Popular" },
      { id: "rating", label: "Highest Rating" },
      { id: "views", label: "Most Viewed" },
      { id: "chapters", label: "Chapters" },
    ];
  }
  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const path = (chapter.additionalInfo?.url ?? "").replace("//", "/");
    const body = await makeRequest({ url: `${DOMAIN}${path}`, method: "GET" });
    const chapterData = parseChapterContent(body);

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      type: "html",
      html: `<html xmlns="http://www.w3.org/1999/xhtml"><head></head><body>${chapterData}</body></html>`,
    };
  }
}

export const NovelBuddy = new NovelBuddyExtension();
