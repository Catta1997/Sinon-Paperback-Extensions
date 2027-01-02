import { ContentRating, SourceIntents, type ExtensionInfo } from "@paperback/types";
import { ContentFormatBadge, ContentSourceBadge } from "@inkdex/extension-badges";

export default {
  name: "NovelsOnline",
  description: "Extension that pulls content from novelsonline.org.",
  version: "1.0.5",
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
