import {
  BasicRateLimiter,
  CookieStorageInterceptor,
  PaperbackInterceptor,
  URL,
  type Cookie,
  type Request,
  type Response,
} from "@paperback/types";
import * as cheerio from "cheerio";
import {
  getDisabledCustomLang,
  getDisabledCustomTags,
  getDisabledCustomUploader,
  getGlobalLanguages,
  getTypes,
} from "./forms/settings";
import {
  ANILIST_API,
  ANILIST_CACHE_MAX_ENTRIES,
  ANILIST_CACHE_TTL,
  type AniListImageCache,
  filterKeys,
  type LanguageStatus,
  type SearchMetadata,
  site,
} from "./models";
import { parseGalleryPage } from "./parsers";

export const rateLimiter = new BasicRateLimiter("main", {
  numberOfRequests: 3, // the extension sets the saved value in `initialise`
  bufferInterval: 1,
  ignoreImages: true,
});

export async function makeRequest(request: Request): Promise<string> {
  const [, buffer] = await Application.scheduleRequest(request);
  return Application.arrayBufferToUTF8String(buffer);
}

/** Prefix shared by every gallery URL. */
const galleryPrefix = () => `${site.domain}/g/`;
export const galleryUrl = (mangaId: string) => `${galleryPrefix()}${mangaId}`;

/** `{ all: "included", en: "excluded" }` -> `["all", "-en"]` */
function languageTokens(status: LanguageStatus | undefined) {
  return Object.entries(status ?? {}).map(([lang, state]) =>
    state === "excluded" ? `-${lang}` : lang,
  );
}

/** f_cats is a bitmask of the categories to *hide*, so the selected ones are subtracted. */
function setCategoryFilter(url: URL, types: string[], skipIfEmpty: boolean) {
  const selected = types.reduce((total, type) => total + Number(type), 0);
  if (skipIfEmpty && selected <= 0) return;
  url.setQueryItem("f_cats", String(1023 - selected));
}

/** Applies the "disable my custom filters" account settings. */
function applyCustomFilters(url: URL) {
  if (getDisabledCustomUploader()) url.setQueryItem("f_sfu", "on");
  if (getDisabledCustomTags()) url.setQueryItem("f_sft", "on");
  if (getDisabledCustomLang()) url.setQueryItem("f_sfl", "on");
}

/** Adds the values of a filter to the search text: `-` excludes, `weak:` is a weak tag. */
function buildFilter(query: string, filter: { id: string; value: string[] }) {
  const isLanguage = filter.id === "language";
  if (isLanguage && filter.value[0] === "all") return query;

  // several languages are combined with OR (`~`), weak tags only exist for non-language filters
  const or = isLanguage && filter.value.length > 1 ? "~" : "";
  for (let value of filter.value) {
    const negative = value.startsWith("-");
    if (negative) value = value.slice(1);
    const weak = value.toLowerCase().startsWith("weak:");
    if (weak) value = value.slice(5);

    let term = value.includes("-") ? value.split("-")[1] : value;
    if (term.includes(" ")) term = `"${term}$"`;

    const weakPrefix = !isLanguage && weak ? "weak:" : "";
    query += ` ${negative ? "-" : ""}${or}${weakPrefix}${filter.id}:${term}`;
  }
  return query;
}

export function searchUrl(title: string, metadata: SearchMetadata, page: string | undefined) {
  const url = new URL(site.domain);
  const isValid = (n: number) => Number.isFinite(n) && n > 0;
  const rating = metadata.rating ?? -1;

  setCategoryFilter(url, metadata.type ?? [], true);
  if (rating >= 0) url.setQueryItem("f_srdd", rating.toString());

  const filters = [
    { id: "language", value: languageTokens(metadata.language) },
    ...filterKeys.map((id) => ({ id, value: metadata[id] ?? [] })),
  ];
  let search = title;
  for (const filter of filters) search = buildFilter(search, filter);
  if (search) url.setQueryItem("f_search", search);

  if (metadata.expunged) url.setQueryItem("f_sh", "on");
  applyCustomFilters(url);

  const min = metadata.minPages ?? 0;
  const max = metadata.maxPages ?? 0;
  if (isValid(min)) url.setQueryItem("f_spf", String(min));
  if (isValid(max)) url.setQueryItem("f_spt", String(max));
  if (page) url.setQueryItem("next", page);

  return url.toString();
}

export function sectionUrl(path: string, page: string | undefined) {
  const url = new URL(site.domain);
  if (path.length > 0) url.setPath(path);
  if (page) url.setQueryItem("next", page);

  setCategoryFilter(url, getTypes(), false);
  url.setQueryItem(
    "f_search",
    buildFilter("", { id: "language", value: languageTokens(getGlobalLanguages()) }),
  );
  applyCustomFilters(url);

  return url.toString();
}

export class MainInterceptor extends PaperbackInterceptor {
  private validImgExtensions = [".jpg", ".jpeg", ".png", ".webp"];

  private isImageUrl(url: string): boolean {
    try {
      const pathname = new URL(url).path.toLowerCase();
      return this.validImgExtensions.some((ext) => pathname.endsWith(ext));
    } catch {
      return false; // not a valid URL, so not an image
    }
  }

  override async interceptRequest(request: Request): Promise<Request> {
    if (Application.filterAdultTitles || Application.filterMatureTitles) {
      throw new Error("Content of this extension are hidden. Check Paperback content settings");
    }
    // AniList must not receive the cookies of the website
    if (request.url === ANILIST_API) {
      return request;
    }
    if (this.isImageUrl(request.url)) {
      if (request.headers && request.headers["nl-link"]) {
        if (request.headers["first"]) {
          delete request.headers["first"];
          return request;
        } else {
          request.url = request.headers["nl-link"];
          return request;
        }
      }
    } else if (request.url.includes(galleryPrefix())) {
      request.cookies = {
        nw: "1",
        ...request.cookies,
      };
    } else {
      request.cookies = {
        sl: "dm_2",
        ...request.cookies,
      };
    }
    request.headers = {
      ...request.headers,
      "user-agent": await Application.getDefaultUserAgent(),
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (response.status >= 300 && response.status < 400) {
      const loggedIn = loginManager.isLoggedIn();
      if (site.requireLogin) {
        throw new Error(
          loggedIn
            ? "ExHentai denied access, your account may not be eligible yet (7-day wait) or your session expired. Try re-login."
            : "Please log in to use ExHentai.",
        );
      }
      throw new Error(loggedIn ? "An Error occurred. Try re-login." : "Please log in on settings");
    }
    if (request.url.includes(galleryPrefix()) && response.status === 404) {
      throw new Error("This Content is no More Available");
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Request to ${request.url} failed with status ${response.status}`);
    }
    if (request.cookies?.["igneous"]?.toLowerCase() === "mystery") {
      delete request.cookies["igneous"];
    }
    return data;
  }
}

/**
 * Chapter pages are placeholder links (`<gallery>?p=<gallery page>&i=<position>`, see
 * `getChapterDetails`): the real `/s/...` link of an image is only looked up when the image is
 * requested, so opening a chapter needs a single request.
 */
export class ImageURLInterceptor extends PaperbackInterceptor {
  override async interceptRequest(request: Request): Promise<Request> {
    const query = new URL(request.url).queryItems;
    const p = Array.isArray(query?.p) ? query.p[0] : query?.p;
    const i = Array.isArray(query?.i) ? query.i[0] : query?.i;
    if (p !== undefined && i !== undefined) {
      const links = await getGalleryLinks(request.url.split("?")[0], Number(p));
      const real = links[Number(i)];
      if (real) request.url = real; // -> /s/token/gid-n
    }
    request.headers = {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:154.0) Gecko/20100101 Firefox/154.0",
      ...request.headers,
    };
    return request;
  }

  override async interceptResponse(
    request: Request,
    _response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    if (!request.url.includes(`${site.domain}/s/`)) {
      return data;
    }

    const $ = cheerio.load(Application.arrayBufferToUTF8String(data));
    const image = $("#i3").find("img#img");

    const newPage = image.attr("onerror") ?? "";
    const match = newPage.match(/'(\d+-\d+)'/);

    if (match?.[1]) {
      request.headers = {
        "nl-link": `${request.url}?nl=${match[1]}`,
        first: "1",
      };
    }

    request.url = image.attr("src") ?? request.url;

    return (await Application.scheduleRequest(request))[1];
  }
}

export class LogInManager {
  loginCookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });
  private readonly AUTH_COOKIE_NAMES = new Set(["ipb_member_id", "ipb_pass_hash"]);

  private getCookie(name: string) {
    return this.loginCookieStorageInterceptor.cookies.find((cookie) => cookie.name === name);
  }

  getAccountID(): string {
    return this.getCookie("ipb_member_id")?.value ?? "ERROR";
  }

  private isAuthCookie(cookie: Cookie): boolean {
    return this.AUTH_COOKIE_NAMES.has(cookie.name);
  }

  checkLoginCookie(cookies: Cookie[]) {
    const cookieNames = new Set(cookies.map((c) => c.name));
    return [...this.AUTH_COOKIE_NAMES].every((name) => cookieNames.has(name));
  }

  isLoggedIn(): boolean {
    const cookies = [...this.loginCookieStorageInterceptor.cookies];
    const logged = this.checkLoginCookie(cookies);
    if (!logged) {
      this.logOut();
    }
    return logged;
  }

  async logIn(cookies: Cookie[]): Promise<void> {
    if (this.checkLoginCookie(cookies)) {
      cookies
        .filter((cookie) => this.isAuthCookie(cookie))
        .forEach((cookie) => {
          cookie.domain = site.domain.split("https://")[1];
          this.loginCookieStorageInterceptor.setCookie(cookie);
        });
      Application.setSecureState(this.getAccountID(), `${site.domain}_username`);
      Application.invalidateDiscoverSections();
    }
  }

  logOut(): void {
    this.loginCookieStorageInterceptor.cookies.forEach((cookie) => {
      this.loginCookieStorageInterceptor.deleteCookie(cookie);
    });
    Application.setSecureState(undefined, `${site.domain}_username`);
    Application.invalidateDiscoverSections();
  }
}

export const loginManager = new LogInManager();

/** Links (`/s/...`) of the images of each gallery page, shared by the images of a chapter. */
const galleryCache = new Map<string, Promise<string[]>>();

export function clearGalleryCache() {
  galleryCache.clear();
}

export function primeGalleryCache(baseUrl: string, p: number, links: string[]) {
  galleryCache.set(`${baseUrl}:${p}`, Promise.resolve(links));
}

export async function fixTable() {
  await makeRequest({ url: `${site.domain}/?inline_set=dm_e`, method: "GET" });
  Application.invalidateDiscoverSections();
}

function getGalleryLinks(baseUrl: string, p: number): Promise<string[]> {
  const key = `${baseUrl}:${p}`;
  let cached = galleryCache.get(key);
  if (!cached) {
    cached = makeRequest({ url: `${baseUrl}?p=${p}`, method: "GET" })
      .then((body) => parseGalleryPage(body).links)
      .catch((error) => {
        galleryCache.delete(key); // never cache a failure
        throw error;
      });
    galleryCache.set(key, cached);
  }
  return cached;
}

/** Images already searched on AniList, without the expired ones. */
export function getAniListCache(): AniListImageCache {
  const cache = (Application.getState("anilistImages") as AniListImageCache | undefined) ?? {};
  return Object.fromEntries(
    Object.entries(cache).filter(([, entry]) => {
      const ttl = entry.image ? ANILIST_CACHE_TTL.found : ANILIST_CACHE_TTL.missing;
      return Date.now() - entry.savedAt < ttl;
    }),
  );
}

export function isAniListCacheEmpty(): boolean {
  const cache = (Application.getState("anilistImages") as AniListImageCache | undefined) ?? {};
  return Object.keys(cache).length === 0;
}

/** Only the newest entries are kept. */
export function setAniListCache(cache: AniListImageCache): void {
  const newest = Object.entries(cache)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .slice(0, ANILIST_CACHE_MAX_ENTRIES);
  Application.setState(Object.fromEntries(newest), "anilistImages");
}
