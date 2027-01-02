import { ContentRating, type ExtensionInfo, SourceIntents } from "@paperback/types";
import {
  ContentFormatBadge,
  ContentImageQualityBadge,
  ContentSourceBadge,
  ContentTranslationBadge,
} from "@inkdex/extension-badges";

export default {
  name: "OmegaScans",
  description: "Extension that pulls content from omegascans.org.",
  version: "1.0.0-alpha.5",
  language: "en",
  icon: "icon.png",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.DISCOVER_SECTION_PROVIDING,
  ],
  badges: [
    ContentTranslationBadge.Good,
    ContentImageQualityBadge.Good,
    ContentSourceBadge.Aggregator,
    ContentFormatBadge.Webtoon,
    ContentFormatBadge.WebNovel,
  ],
  developers: [
    {
      name: "Catta1997",
      github: "https://github.com/Catta1997",
    },
  ],
} satisfies ExtensionInfo;
