import { buttonClass } from "../ui/button";

/** The name row's right-hand icon buttons (locate, settings, minimize) share this one class, so they size and centre alike: 32px visible, a 44px hit area on a phone. Icons inside are `BAR_ICON`. */
export const BAR_ICON_BUTTON = buttonClass(
  "ghost",
  "default",
  "size-(--control-h-sm) min-h-0 min-w-0 px-0 text-muted-foreground max-md:before:absolute max-md:before:-inset-1.5 max-md:before:content-['']",
);
export const BAR_ICON = "size-4";
