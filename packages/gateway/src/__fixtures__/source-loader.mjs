import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) =>
    next(context.parentURL?.endsWith(".ts") && specifier.startsWith(".") ? specifier.replace(/\.js$/, ".ts") : specifier, context),
});
