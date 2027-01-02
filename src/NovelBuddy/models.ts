export interface SearchResponse {
  data: {
    items: NovelItem[];
    pagination: { has_next: boolean };
  };
}

export interface NovelItem {
  id: string;
  url: string;
  name: string;
  cover: string;
}

export interface ChapterResponse {
  success: boolean;
  data?: {
    chapters?: ChapterItem[];
  };
}

export interface ChapterItem {
  id: string;
  url: string;
  name: string;
  updated_at?: string;
}

export interface NovelInfo {
  props: {
    pageProps: {
      initialManga: {
        id: string;
        url: string;
        name: string;
        slug: string;
        cover: string;
        status: string;
        rating: number;
        isAdult: boolean;
        authors: NameObject[];
        artists: NameObject[];
        genres: NameObject[];
        summary: string;
        cv: number;
      };
    };
  };
}

export interface GenresList {
  success: boolean;
  data: {
    items: NameObject[];
  };
}

export interface NameObject {
  name: string;
  slug: string;
}

export interface FilterType {
  id: string;
  value: string;
}

export type NovelBuddyMetadata = {
  page: number;
};

export type NovelBuddySearchMetadata = {
  genres?: Record<string, "included" | "excluded">;
  exclude?: string[];
  status?: string[];
  type?: string[];
  demographic?: string[];
};

export type PopularNovel = {
  id: string;
  url: string;
  name: string;
  slug: string;
  cover: string;
  status: string;
  rating: number;
  isAdult: boolean | null;
  updated_at: string;
  cv: number;
  trending_score: number;
};

export type SectionResponse<T> = {
  data: { items: T[] };
};

export type ListedNovel = {
  id: string;
  url: string;
  name: string;
  cover: string;
  rating?: number;
  is_adult?: boolean | null;
  latest_chapters?: { number?: number; name?: string }[];
};

export type ListResponse = {
  data: {
    items: ListedNovel[];
    pagination?: { has_next: boolean };
  };
};

export const API = "https://api.novelbuddy.me/";
export const DOMAIN = "https://novelbuddy.me/";

export const STATUS: FilterType[] = [
  { id: "", value: "All Status" },
  { id: "ongoing", value: "ongoing" },
  { id: "completed", value: "Completed" },
  { id: "hiatus", value: "Hiatus" },
  { id: "cancelled", value: "Cancelled" },
];

export const CONTENT_TYPE: FilterType[] = [
  { id: "", value: "All Types" },
  { id: "manga", value: "Manga" },
  { id: "manhwa", value: "Manhwa" },
  { id: "manhua", value: "Manhua" },
];

export const DEMOGRAPHIC: FilterType[] = [
  { id: "", value: "All Types" },
  { id: "shounen", value: "Shounen" },
  { id: "shoujo", value: "Shoujo" },
  { id: "seinen", value: "Seinen" },
  { id: "josei", value: "Josei" },
];
