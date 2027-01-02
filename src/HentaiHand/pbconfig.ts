import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";
import {
  ContentFormatBadge,
  ContentImageQualityBadge,
  ContentSourceBadge,
  ContentTranslationBadge,
} from "@inkdex/extension-badges";

export default {
  name: "HentaiHand",
  description: "Extension that pulls content from hentaihand.com.",
  version: "1.0.0-alpha.7",
  icon: "icon.png",
  language: "en",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [
    ContentTranslationBadge.Good,
    ContentImageQualityBadge.Good,
    ContentSourceBadge.Aggregator,
    ContentFormatBadge.Manga,
    ContentFormatBadge.Doujinshi,
  ],
  developers: [
    {
      name: "Catta1997",
      github: "https://github.com/Catta1997",
    },
  ],
} satisfies ExtensionInfo;
