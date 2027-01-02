import { ContentRating } from "@paperback/types";
import { basePbConfig } from "../FansubGeneric/basePbConfig";

const pbConfig = basePbConfig;

pbConfig.name = "BlueSolo";
pbConfig.description = "Extension that pulls content from bluesolo.org.";
pbConfig.language = "fr";
pbConfig.icon = "icon.png";
pbConfig.contentRating = ContentRating.EVERYONE;
pbConfig.badges = [
  {
    label: "French 🇫🇷",
    textColor: "#ffffff",
    backgroundColor: "#2865ea",
  },
  ...pbConfig.badges,
];

export default pbConfig;
