// The coverage canary: with this variable set, every wp rule reports every file it visits and checks nothing else.
// check:rules runs the real lint script that way to see which files each rule reaches. It only adds errors.
export const CANARY = "WP_COVERAGE_CANARY";
/** Prefix of the report that carries a file's counts for the counted limits, in the same run. */
export const COUNTS = "WP_COUNTS ";

export const withCanary = (rule, count) => ({
  ...rule,
  create: (context) => {
    if (process.env[CANARY] !== "1") return rule.create(context);
    return {
      Program: (node) => {
        context.report({ node, message: CANARY });
        if (count) context.report({ node, message: `${COUNTS}${JSON.stringify(count(context))}` });
      },
    };
  },
});
