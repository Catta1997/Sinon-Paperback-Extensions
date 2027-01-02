import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";
import { ContentFormatBadge, ContentSourceBadge } from "@inkdex/extension-badges";

export default {
  name: "RokuHentai",
  description: "Extension that pulls content from rokuhentai.com.",
  version: "1.0.0-alpha.8",
  language: "multi",
  icon: "icon.png",
  contentRating: ContentRating.ADULT,
  capabilities: [
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
    SourceIntents.CLOUDFLARE_BYPASS_PROVIDING,
  ],
  badges: [ContentSourceBadge.Aggregator, ContentFormatBadge.Manga, ContentFormatBadge.Doujinshi],
  developers: [
    {
      name: "Catta1997",
      github: "https://github.com/Catta1997",
    },
  ],
} satisfies ExtensionInfo;
