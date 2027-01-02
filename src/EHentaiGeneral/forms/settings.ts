import {
  ButtonRow,
  closureSelector,
  Form,
  FormConfirmationError,
  InputRow,
  LabelRow,
  NavigationRow,
  Section,
  SelectRow,
  StepperRow,
  ToggleRow,
  TriStateSelectRow,
  WebViewRow,
  type Cookie,
} from "@paperback/types";
import { SectionsOrder } from "paperback-sections";
import {
  fixTable,
  isAniListCacheEmpty,
  loginManager,
  rateLimiter,
  setAniListCache,
} from "../network";
import {
  discoverSection,
  filterKeys,
  languageAll,
  site,
  typeFilter,
  type FilterKey,
  type LanguageStatus,
  type SearchMetadata,
} from "../models";

export const sections = new SectionsOrder(discoverSection);

// The keys of the saved state are the ones of previous versions: do not change them.

/** Categories shown in the sections (and used by default in the search). */
export function getTypes(): string[] {
  return (Application.getState("_type") as string[] | undefined) ?? [];
}

export function setTypes(value: string[]): void {
  Application.setState(value, "_type");
}

/** Default languages of the search. */
export function getLanguages(): LanguageStatus {
  return (Application.getState("_languages") as LanguageStatus | undefined) ?? { all: "included" };
}

export function setLanguages(value: LanguageStatus): void {
  Application.setState(value, "_languages");
}

/** Languages of the sections. */
export function getGlobalLanguages(): LanguageStatus {
  return (
    (Application.getState("_globalLanguages") as LanguageStatus | undefined) ?? { all: "included" }
  );
}

export function setGlobalLanguages(value: LanguageStatus): void {
  Application.setState(value, "_globalLanguages");
}

/** Default filter of the search for a tag namespace, stored as a comma separated list. */
export function getFilterList(key: FilterKey): string[] {
  return ((Application.getState(`_${key}`) as string | undefined) ?? "").split(",").filter(Boolean);
}

export function setFilterList(key: FilterKey, value: string[]): void {
  Application.setState(value.join(","), `_${key}`);
}

export function getDisabledCustomLang(): boolean {
  return (Application.getState("_custom_lang") as boolean | undefined) ?? false;
}

export function setDisabledCustomLang(value: boolean): void {
  Application.setState(value, "_custom_lang");
}

export function getDisabledCustomUploader(): boolean {
  return (Application.getState("_custom_upl") as boolean | undefined) ?? false;
}

export function setDisabledCustomUploader(value: boolean): void {
  Application.setState(value, "_custom_upl");
}

export function getDisabledCustomTags(): boolean {
  return (Application.getState("_custom_tags") as boolean | undefined) ?? false;
}

export function setDisabledCustomTags(value: boolean): void {
  Application.setState(value, "_custom_tags");
}

export function getHideEmptyFav(): boolean {
  return (Application.getState("_emptyFav") as boolean | undefined) ?? false;
}

export function setHideEmptyFav(value: boolean): void {
  Application.setState(value, "_emptyFav");
}

/** Requests per second. */
export function getRateLimit(): number {
  return (Application.getState("RateFilter") as number | undefined) ?? 3;
}

export function setRateLimit(value: number): void {
  Application.setState(value, "RateFilter");
}

/** Automatic Table Fix. */
export function getAutoTableFix(): boolean {
  return (Application.getState("autoTableFix") as boolean | undefined) ?? true;
}

export function setAutoTableFix(value: boolean): void {
  Application.setState(value, "autoTableFix");
}

// AniList images, with the keys of the previous versions.

export function getAniListImages(): boolean {
  return (Application.getState("_characterImages") as boolean | undefined) ?? false;
}

export function setAniListImages(value: boolean): void {
  Application.setState(value, "_characterImages");
}

export function getAniListFallback(): boolean {
  return (Application.getState("_charactersFallback") as boolean | undefined) ?? false;
}

export function setAniListFallback(value: boolean): void {
  Application.setState(value, "_charactersFallback");
}

/** Minimum similarity between a name and the one on AniList. */
export function getAniListThreshold(): number {
  return (Application.getState("_searchThreshold") as number | undefined) ?? 0.85;
}

export function setAniListThreshold(value: number): void {
  Application.setState(value, "_searchThreshold");
}

export function getDefaultMetadata(favoriteID: string = ""): SearchMetadata {
  const filters: Partial<Record<FilterKey, string[]>> = {};
  for (const key of filterKeys) {
    const list = getFilterList(key);
    if (list.length > 0) filters[key] = list;
  }
  return {
    type: getTypes(),
    language: getLanguages(),
    ...filters,
    ...(favoriteID.length > 0 && { favoriteID }),
  };
}

export function getTypeOptions(): { id: string; title: string }[] {
  return typeFilter.map((type) => ({ id: type.id, title: type.value }));
}

export function getLanguageOptions(): { id: string; title: string }[] {
  return [{ id: "all", value: "All", flag: "🌍" }, ...languageAll].map((lang) => ({
    id: lang.id,
    title: `${lang.flag} ${lang.value}`,
  }));
}

/**
 * Normalizes a language selection coming from a TriStateSelectRow:
 * - "all" can never be excluded
 * - selecting "all" clears every other language
 * - selecting another language while "all" is active drops "all"
 * - an empty selection falls back to "all"
 */
export function normalizeLanguageSelection(
  previous: LanguageStatus,
  value: LanguageStatus,
): LanguageStatus {
  if (value.all === "excluded") value.all = "included";

  const hadAll = previous.all === "included";
  const hasAll = value.all === "included";

  if (!hadAll && hasAll) return { all: "included" };
  if (hadAll && hasAll && Object.keys(value).length > 1) delete value.all;
  return Object.keys(value).length === 0 ? { all: "included" } : value;
}

export class SettingsForm extends Form {
  /** Resolves the `onHandle_<namespace>` selectors of the tag filter inputs. */
  onValueChangeLabelProxy = new Proxy(this, {
    has(target, p) {
      return typeof p === "string" && p.startsWith("onHandle_") ? true : Object.hasOwn(target, p);
    },

    get(target, p) {
      if (typeof p === "string" && p.startsWith("onHandle_")) {
        const key = p.slice("onHandle_".length) as FilterKey;
        return async (value: string) => {
          setFilterList(key, value.split(",").filter(Boolean));
          target.reloadForm();
        };
      }
      // @ts-ignore
      return target[p];
    },
  });
  userAgent: string = "";
  constructor(userAgent: string) {
    super();
    this.userAgent = userAgent;
  }

  override getSections() {
    const types = getTypeOptions();
    const languages = getLanguageOptions();
    const loggedIn = loginManager.isLoggedIn();
    const filterInputs = filterKeys.map((filter) =>
      InputRow(filter, {
        title: filter.charAt(0).toUpperCase() + filter.slice(1),
        value: getFilterList(filter).join(","),
        // @ts-expect-error the dynamic `onHandle_*` selector is resolved by onValueChangeLabelProxy
        onValueChange: Application.Selector(this.onValueChangeLabelProxy, `onHandle_${filter}`),
      }),
    );
    return [
      Section(
        {
          id: "account",
          header: "Account Settings",
        },
        [
          WebViewRow("loginRow", {
            title: "Login",
            request: {
              url: "https://e-hentai.org/bounce_login.php",
              method: "GET",
              headers: { "user-agent": this.userAgent },
            },
            isHidden: loggedIn,
            onComplete: Application.Selector(this as SettingsForm, "handleLogin"),
            onCancel: Application.Selector(this as SettingsForm, "handleLoginCancel"),
          }),
          LabelRow("logged", {
            title: "Logged in as",
            subtitle: `Account ID: ${
              (Application.getSecureState(`${site.domain}_username`) as string) ??
              loginManager.getAccountID()
            }`,
            isHidden: !loggedIn,
          }),
          ButtonRow("logout", {
            title: "Logout",
            isHidden: !loggedIn,
            onSelect: Application.Selector(this as SettingsForm, "handleLogoutButton"),
          }),
          ...(site.requireLogin
            ? [
                LabelRow("loginInfo", {
                  title: "Warning",
                  subtitle: "Account must be at least 7-days old to work",
                }),
              ]
            : []),
        ],
      ),
      Section(
        {
          id: "update_settings",
          header: "Global Settings",
          footer: "Filter Settings",
        },
        [
          SelectRow("hide_type", {
            title: "Type",
            subtitle: "Affect search and sections",
            value: getTypes().length > 0 ? getTypes() : typeFilter.map((t) => t.id),
            layout: "list",
            items: types,
            minItemCount: 1,
            maxItemCount: types.length,
            onValueChange: Application.Selector(this as SettingsForm, "handleTypeChange"),
          }),
          StepperRow("rate_limit", {
            title: "Rate Limit",
            subtitle: "Set Custom Rate Limit",
            value: getRateLimit(),
            minValue: 1,
            maxValue: 100,
            stepValue: 1,
            loopOver: false,
            onValueChange: Application.Selector(this as SettingsForm, "handleRateLimitChange"),
          }),
          ToggleRow("custom_len", {
            title: "Languages",
            subtitle: loggedIn
              ? "Disable custom filter for languages"
              : "Available only when Logged In",
            value: getDisabledCustomLang(),
            isDisabled: !loggedIn,
            onValueChange: Application.Selector(this as SettingsForm, "handleCustomLangChange"),
          }),
          ToggleRow("custom_upl", {
            title: "Uploader",
            subtitle: loggedIn
              ? "Disable custom filter for uploader"
              : "Available only when Logged In",
            value: getDisabledCustomUploader(),
            isDisabled: !loggedIn,
            onValueChange: Application.Selector(this as SettingsForm, "handleCustomUploaderChange"),
          }),
          ToggleRow("custom_tags", {
            title: "Tags",
            subtitle: loggedIn ? "Disable custom filter for tags" : "Available only when Logged In",
            value: getDisabledCustomTags(),
            isDisabled: !loggedIn,
            onValueChange: Application.Selector(this as SettingsForm, "handleCustomTagsChange"),
          }),
        ],
      ),
      Section(
        {
          id: "table_fix_section",
          header: "Table Fix",
        },
        [
          ButtonRow("table_fix", {
            title: "Fix Table Issue",
            onSelect: Application.Selector(this as SettingsForm, "handleTableFix"),
          }),
          ToggleRow("auto_table_fix", {
            title: "Automatc Fix Table Issue",
            value: getAutoTableFix(),
            onValueChange: Application.Selector(this as SettingsForm, "handleAutomaticTableFix"),
          }),
        ],
      ),
      Section(
        {
          id: "sections_section",
          header: "Sections",
        },
        [
          TriStateSelectRow("def_languages_global", {
            title: "Languages",
            subtitle: "This settings will not be applied to 'Popular' and 'Favorite' Sections",
            value: getGlobalLanguages(),
            layout: "list",
            items: languages,
            allowExclusion: true,
            allowEmptySelection: false,
            onValueChange: Application.Selector(
              this as SettingsForm,
              "handleGlobalLanguagesChange",
            ),
          }),
          ToggleRow("emptyFavorite", {
            value: getHideEmptyFav(),
            title: "Hide favorite sections with 0 elements",
            subtitle:
              "If this is enabled, on Favorite section you will see `Favorite` with 0 elements",
            onValueChange: Application.Selector(this as SettingsForm, "handleHideEmptyFavChange"),
          }),
          NavigationRow("sectionOrder", {
            title: "Sections Order",
            form: sections.getSettings(),
          }),
        ],
      ),
      Section(
        {
          id: "anilist_section",
          header: "Character, Series and Artist Images",
          footer: "All images are provided by AniList",
        },
        [
          ToggleRow("anilist_images", {
            title: "Character and Artist Images",
            subtitle: "Fetch the images of characters, series and artists",
            value: getAniListImages(),
            onValueChange: closureSelector(this, "anilist_images", async (value: boolean) => {
              setAniListImages(value);
              this.reloadForm();
            }),
          }),
          ToggleRow("anilist_fallback", {
            title: "Fallback",
            subtitle: "Search a character by name when it is not in the cast of the series",
            value: getAniListFallback(),
            isDisabled: !getAniListImages(),
            onValueChange: closureSelector(this, "anilist_fallback", async (value: boolean) => {
              setAniListFallback(value);
              setAniListCache({});
              this.reloadForm();
            }),
          }),
          StepperRow("anilist_threshold", {
            title: "Search Threshold",
            subtitle: "Minimum similarity with the name on AniList",
            value: getAniListThreshold(),
            isDisabled: !getAniListImages(),
            minValue: 0,
            maxValue: 1,
            stepValue: 0.01,
            loopOver: false,
            onValueChange: closureSelector(this, "anilist_threshold", async (value: number) => {
              setAniListThreshold(value);
              setAniListCache({});
              this.reloadForm();
            }),
          }),
          ButtonRow("anilist_clear_cache", {
            title: "Clear Cached Images",
            isDisabled: !getAniListImages() || isAniListCacheEmpty(),
            onSelect: Application.Selector(this as SettingsForm, "handleClearCache"),
          }),
        ],
      ),
      Section(
        {
          id: "default_value",
          header: "Default Search Filter",
        },
        [
          TriStateSelectRow("def_languages", {
            title: "Language",
            value: getLanguages(),
            layout: "list",
            items: languages,
            allowExclusion: true,
            allowEmptySelection: false,
            maximum: languages.length,
            onValueChange: Application.Selector(this as SettingsForm, "handleLanguagesChange"),
          }),
          ...filterInputs,
        ],
      ),
    ];
  }

  async handleLogin(cookies: Cookie[]): Promise<void> {
    await loginManager.logIn(cookies); // also invalidates the discover sections
    this.reloadForm();
  }

  async handleLoginCancel(): Promise<void> {
    this.reloadForm();
  }

  async handleLogoutButton(): Promise<void> {
    throw new FormConfirmationError(
      Application.Selector(this as SettingsForm, "handleLogoutConfirm"),
      "Do you want to logout?",
    );
  }

  async handleLogoutConfirm(): Promise<void> {
    loginManager.logOut();
    this.reloadForm();
  }

  async handleTypeChange(value: string[]): Promise<void> {
    setTypes(value);
    this.reloadForm();
  }

  async handleRateLimitChange(value: number): Promise<void> {
    setRateLimit(value);
    rateLimiter.options.numberOfRequests = value;
    this.reloadForm();
  }

  async handleCustomLangChange(value: boolean): Promise<void> {
    setDisabledCustomLang(value);
    this.reloadForm();
  }

  async handleCustomUploaderChange(value: boolean): Promise<void> {
    setDisabledCustomUploader(value);
    this.reloadForm();
  }

  async handleCustomTagsChange(value: boolean): Promise<void> {
    setDisabledCustomTags(value);
    this.reloadForm();
  }

  async handleGlobalLanguagesChange(value: LanguageStatus): Promise<void> {
    setGlobalLanguages(normalizeLanguageSelection(getGlobalLanguages(), value));
    this.reloadForm();
  }

  async handleLanguagesChange(value: LanguageStatus): Promise<void> {
    setLanguages(normalizeLanguageSelection(getLanguages(), value));
    this.reloadForm();
  }

  async handleHideEmptyFavChange(value: boolean): Promise<void> {
    setHideEmptyFav(value);
    this.reloadForm();
  }

  async handleTableFix(): Promise<void> {
    throw new FormConfirmationError(
      Application.Selector(this as SettingsForm, "handleTableFixConfirm"),
      "Do you want to fix table view? WARNING: this will change your account `display mode` preferences",
    );
  }

  async handleTableFixConfirm(): Promise<void> {
    await fixTable();
    this.reloadForm();
  }

  async handleAutomaticTableFix(value: boolean): Promise<void> {
    setAutoTableFix(value);
    this.reloadForm();
  }

  async handleClearCache(): Promise<void> {
    throw new FormConfirmationError(
      Application.Selector(this as SettingsForm, "handleClearCacheConfirm"),
      "Do you want to clear images cache?",
    );
  }

  async handleClearCacheConfirm(): Promise<void> {
    setAniListCache({});
    this.reloadForm();
  }
}
