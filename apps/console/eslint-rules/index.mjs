// Local eslint plugin: console-specific accessibility rules the stock jsx-a11y set does not cover.
import iconButtonName from "./icon-button-name.mjs";
import noCrossSystemImport from "./no-cross-system-import.mjs";
import noRawViewport from "./no-raw-viewport.mjs";
import smallTapTarget from "./small-tap-target.mjs";

export default {
  rules: {
    "icon-button-name": iconButtonName,
    "small-tap-target": smallTapTarget,
    "no-raw-viewport": noRawViewport,
    "no-cross-system-import": noCrossSystemImport,
  },
};
