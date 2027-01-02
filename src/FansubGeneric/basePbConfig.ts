import {
  ContentRating,
  type ExtensionInfo,
  type SourceBadge,
  SourceIntents,
} from "@paperback/types";
import {
  ContentFormatBadge,
  ContentSourceBadge,
  ContentTranslationBadge,
} from "@inkdex/extension-badges";

/** Bump it when the shared implementation changes. */
export const BASE_VERSION = "1.0.6";

export const basePbConfig = {
  name: "",
  description: "",
  version: BASE_VERSION,
  icon: "",
  language: "",
  capabilities: [
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [
    ContentFormatBadge.Manga,
    ContentTranslationBadge.Good,
    ContentSourceBadge.Scanlator,
  ] as SourceBadge[],
  developers: [
    {
      name: "Catta1997",
      website: "https://github.com/Catta1997",
    },
  ],
  contentRating: "SAFE" as ContentRating,
} satisfies ExtensionInfo;
