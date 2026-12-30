// The Oxlint plugin "wp": this repo's own code rules. How to add one: ../README.md.
import boundaries from "./boundaries/boundaries.mjs";
import { withCanary } from "./canary.mjs";
import iconButtonName from "./console/icon-button-name.mjs";
import noClientCall from "./console/no-client-call.mjs";
import noFromParam from "./console/no-from-param.mjs";
import noCrossSystemImport from "./console/no-cross-system-import.mjs";
import noModuleState from "./console/no-module-state.mjs";
import noRawViewport from "./console/no-raw-viewport.mjs";
import smallTapTarget from "./console/small-tap-target.mjs";
import { countComments } from "./ratchet/count.mjs";
import reservedText from "./safety/reserved-text.mjs";
import expectedError from "./test-code/expected-error.mjs";
import noElementEqual from "./test-code/no-element-equal.mjs";
import literalCheck from "./test-code/literal-check.mjs";
import noOwnMock from "./test-code/no-own-mock.mjs";
import noSkippedTest from "./test-code/no-skipped-test.mjs";

export default {
  meta: { name: "wp" },
  rules: Object.fromEntries(
    Object.entries({
      boundaries,
      "reserved-text": reservedText,
      "icon-button-name": iconButtonName,
      "small-tap-target": smallTapTarget,
      "no-raw-viewport": noRawViewport,
      "no-cross-system-import": noCrossSystemImport,
      "no-client-call": noClientCall,
      "no-module-state": noModuleState,
      "no-from-param": noFromParam,
      "no-own-mock": noOwnMock,
      "expected-error": expectedError,
      "literal-check": literalCheck,
      "no-element-equal": noElementEqual,
      "no-skipped-test": noSkippedTest,
    }) // One rule also carries the counts for the counted limits, so that each file is counted once.
      .map(([name, rule]) => [name, withCanary(rule, name === "boundaries" ? countComments : undefined)]),
  ),
};
