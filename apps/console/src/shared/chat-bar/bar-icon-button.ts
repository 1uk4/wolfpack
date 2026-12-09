import { buttonClass } from "../ui/button";

/** The header's right-hand icon buttons (locate, settings, minimize) share this one class, so they size and centre alike. Icons inside are `BAR_ICON`. */
export const BAR_ICON_BUTTON = buttonClass("ghost", "default", "min-w-(--hit) px-0 md:size-(--control-h) md:min-w-0 text-muted-foreground");
export const BAR_ICON = "size-4";
