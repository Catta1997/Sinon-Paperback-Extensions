import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";
import { ContentFormatBadge, ContentSourceBadge } from "@inkdex/extension-badges";

export default {
  name: "NovelBuddy",
  description: "Extension that pulls content from novelbuddy.me.",
  version: "1.0.9",
  language: "en",
  icon: "icon.png",
  contentRating: ContentRating.EVERYONE,
  capabilities: [
    SourceIntents.DISCOVER_SECTION_PROVIDING,
    SourceIntents.SEARCH_RESULT_PROVIDING,
    SourceIntents.CHAPTER_PROVIDING,
  ],
  badges: [
    ContentSourceBadge.Aggregator,
    ContentFormatBadge.WebNovel,
    ContentFormatBadge.LightNovel,
  ],
  developers: [
    {
      name: "Catta1997",
      github: "https://github.com/Catta1997",
    },
  ],
} satisfies ExtensionInfo;
