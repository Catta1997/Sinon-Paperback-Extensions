import { ContentRating, type MangaInfo, type SearchResultItem, type Tag } from "@paperback/types";
import * as cheerio from "cheerio";
import type { SearchJson } from "./models";

export function parseSearchResults(body: string): {
  items: SearchResultItem[];
  next: string | null;
} {
  const json = JSON.parse(body) as SearchJson;
  const items: SearchResultItem[] = [];
  for (const card of json["manga-cards"]) {
    const $ = cheerio.load(card);
    const root = $(".site-manga-card");
    const id = root.attr("id")?.split("site-manga-card-")[1];
    const title = root.find(".site-manga-card__title--primary").text().trim();
    if (!id || !title) continue;
    const style = root.find(".site-manga-card__media--japanese-b6").attr("style") ?? "";
    items.push({
      mangaId: id,
      title,
      subtitle: root.find(".site-manga-card__title--secondary").text().trim() || undefined,
      imageUrl: style.match(/url\(["']?(.*?)["']?\)/)?.[1] ?? "",
      contentRating: ContentRating.ADULT,
    });
  }
  return { items, next: json.next };
}

/** The cover is added by the caller. */
export function parseMangaDetails(body: string): Omit<MangaInfo, "thumbnailUrl"> {
  const $ = cheerio.load(body);
  const primaryTitle = $("title").text().split(" - Roku")[0].trim();
  if (!primaryTitle) throw new Error("No title found on the details page");

  const pages = $(".mdc-typography--caption.site-manga-info__title-text").text().match(/\d+/);
  const description = $('meta[name="description"]').attr("content") ?? "";
  const tags: Tag[] = description
    .split(",")
    .slice(1)
    .map((tag) => ({ id: "genre", title: tag.trim() }));

  return {
    primaryTitle,
    secondaryTitles: [],
    synopsis: "",
    contentRating: ContentRating.ADULT,
    additionalInfo: { pages: pages?.[0] ?? "0" },
    tagGroups: [{ id: "genres", title: "genres", tags }],
  };
}
