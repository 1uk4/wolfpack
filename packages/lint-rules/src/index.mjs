// The Oxlint plugin "wp": this repo's own code rules. How to add one: ../README.md.
import boundaries from "./boundaries/boundaries.mjs";
import { withCanary } from "./canary.mjs";

export default {
  meta: { name: "wp" },
  rules: Object.fromEntries(Object.entries({ boundaries }).map(([name, rule]) => [name, withCanary(rule)])),
};
