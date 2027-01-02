import { ContentRating } from "@paperback/types";
import { basePbConfig } from "../FansubGeneric/basePbConfig";

const pbConfig = basePbConfig;

pbConfig.name = "GTOTheGreatSite";
pbConfig.description = "Extension that pulls content from reader.gtothegreatsite.net.";
pbConfig.language = "it";
pbConfig.icon = "icon.png";
pbConfig.contentRating = ContentRating.EVERYONE;
pbConfig.badges = [
  {
    label: "Italian 🇮🇹",
    textColor: "#ffffff",
    backgroundColor: "#28eac2",
  },
  ...pbConfig.badges,
];
export default pbConfig;
