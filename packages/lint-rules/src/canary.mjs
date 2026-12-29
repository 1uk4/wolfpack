// The coverage canary: with this variable set, every wp rule reports every file it visits and checks nothing else.
// check:rules runs the real lint script that way to see which files each rule reaches. It only adds errors.
export const CANARY = "WP_COVERAGE_CANARY";

export const withCanary = (rule) => ({
  ...rule,
  create: (context) => (process.env[CANARY] === "1" ? { Program: (node) => context.report({ node, message: CANARY }) } : rule.create(context)),
});
