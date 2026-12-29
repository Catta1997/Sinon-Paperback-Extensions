import { ContentRating, type ExtensionInfo, SourceIntents } from "@paperback/types";

/** Bump it when the shared implementation changes: it updates every extension built on it. */
export const BASE_VERSION = "1.5.0";

export const basePbConfig = {
  name: "EHentai",
  description: "Extension that pulls content from E-Hentai.",
  version: BASE_VERSION,
  icon: "icon.png",
  language: "multi",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.SETTINGS_FORM_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.MANAGED_COLLECTION_PROVIDING,
  ],
  badges: [],
  developers: [
    {
      name: "Catta1997",
      github: "https://github.com/Catta1997",
    },
  ],
} satisfies ExtensionInfo;
