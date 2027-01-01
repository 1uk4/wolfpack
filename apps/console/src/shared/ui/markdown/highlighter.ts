import {
  bundledLanguages,
  bundledLanguagesInfo,
  createHighlighter,
  type BundledLanguage,
  type BundledTheme,
  type GrammarState,
  type Highlighter,
  type ThemedToken,
  type TokensResult,
} from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { CodeHighlighterPlugin, HighlightOptions } from "streamdown";

type Done = (result: TokensResult) => void;
type Loaded = { ready?: Highlighter; loading: Promise<Highlighter> };
export type Growing = {
  key: string;
  code: string;
  done: string;
  lines: ThemedToken[][];
  state?: GrammarState | undefined;
  result?: TokensResult | undefined;
  wake?: (() => void) | undefined;
  failed?: boolean;
};

export const newGrowing = (): Growing => ({ key: "", code: "", done: "", lines: [] });

const engine = createJavaScriptRegexEngine({ forgiving: true });
const aliases = new Map(bundledLanguagesInfo.flatMap((info) => (info.aliases ?? []).map((alias) => [alias, info.id] as const)));
const languages = new Set(Object.keys(bundledLanguages));
const resolve = (language: string) => {
  const name = language.trim().toLowerCase();
  return aliases.get(name) ?? name;
};
const themeName = (theme: HighlightOptions["themes"][number]) => (typeof theme === "string" ? theme : (theme.name ?? "custom"));

const plain = (code: string) =>
  ({
    bg: "transparent",
    fg: "inherit",
    tokens: code.split("\n").map((content) => [{ content, offset: 0, color: "inherit", bgColor: "transparent", htmlStyle: {} }]),
  }) as TokensResult;

const shift = (lines: ThemedToken[][], by: number) => (by ? lines.map((line) => line.map((token) => ({ ...token, offset: token.offset + by }))) : lines);

export function createCodeHighlighter(load = createHighlighter, themes: [BundledTheme, BundledTheme] = ["github-light", "github-dark"]) {
  const highlighters = new Map<string, Loaded>();
  const results = new Map<string, Map<string, TokensResult>>();
  const pending = new Map<string, Set<Done>>();
  const open = new Set<Growing>();

  function highlighterFor(language: string, names: HighlightOptions["themes"], key: string): Loaded {
    let entry = highlighters.get(key);
    if (!entry) {
      const created: Loaded = { loading: load({ themes: names as BundledTheme[], langs: [language as BundledLanguage], engine }) };
      created.loading.then(
        (ready) => void (created.ready = ready),
        () => {},
      );
      highlighters.set(key, (entry = created));
    }
    return entry;
  }

  function grow(growing: Growing, code: string, key: string, tokenise: (code: string, state: GrammarState | undefined) => TokensResult) {
    open.add(growing);
    const restart = () => Object.assign(growing, { key, done: "", lines: [], state: undefined, result: undefined });
    if (growing.key !== key || !code.startsWith(growing.done)) restart();
    if (growing.result && growing.code === code) return growing.result;
    const end = code.lastIndexOf("\n") + 1;
    // This runs inside a React effect: a throw from shiki must not reach it.
    try {
      if (end > growing.done.length) {
        const next = tokenise(code.slice(growing.done.length, code[end - 2] === "\r" ? end - 2 : end - 1), growing.state);
        for (const line of shift(next.tokens, growing.done.length)) growing.lines.push(line);
        growing.state = next.grammarState;
        growing.done = code.slice(0, end);
      }
      const last = tokenise(code.slice(end), growing.state);
      growing.code = code;
      return (growing.result = { ...last, tokens: growing.lines.concat(shift(last.tokens, end)) });
    } catch (error) {
      restart();
      if (!growing.failed) console.error("Failed to highlight code:", error);
      growing.failed = true;
      return plain(code);
    }
  }

  function highlight(options: HighlightOptions, callback?: Done, growing?: Growing): TokensResult | null {
    const { code } = options;
    const resolved = resolve(options.language);
    const language = languages.has(resolved) ? resolved : "text";
    const names = [themeName(options.themes[0]), themeName(options.themes[1])] as const;
    const key = `${resolve(options.language)}:${names[0]}:${names[1]}`;
    // Keyed by the language loaded, not the name asked for: unknown and half-typed names share one highlighter.
    const entry = highlighterFor(language, options.themes, `${language}:${names[0]}:${names[1]}`);
    const tokenise = (highlighter: Highlighter, source: string, grammarState?: GrammarState) =>
      highlighter.codeToTokens(source, {
        lang: (highlighter.getLoadedLanguages().includes(resolved) ? resolved : "text") as BundledLanguage,
        themes: { light: names[0], dark: names[1] },
        ...(grammarState && { grammarState }),
      });

    if (growing) {
      const ready = entry.ready;
      if (ready) return grow(growing, code, key, (source, state) => tokenise(ready, source, state));
      growing.wake = callback && (() => callback(highlight(options, callback, growing)!));
      entry.loading
        .then(() => {
          const wake = growing.wake;
          growing.wake = undefined;
          wake?.();
        })
        .catch((error) => console.error("Failed to highlight code:", error));
      return plain(code);
    }

    let known = results.get(key);
    if (!known) results.set(key, (known = new Map()));
    const hit = known.get(code);
    if (hit) return hit;
    for (const done of open) {
      if (done.key !== key || done.code !== code || !done.result) continue;
      open.delete(done);
      known.set(code, done.result);
      return done.result;
    }
    const id = `${key}:${code}`;
    const waiting = pending.get(id);
    if (waiting) {
      if (callback) waiting.add(callback);
      return null;
    }
    const callbacks = new Set<Done>(callback ? [callback] : []);
    pending.set(id, callbacks);
    entry.loading
      .then((highlighter) => {
        const result = tokenise(highlighter, code);
        known.set(code, result);
        for (const done of callbacks) done(result);
      })
      .catch((error) => console.error("Failed to highlight code:", error))
      .finally(() => pending.delete(id));
    return null;
  }

  return {
    name: "shiki" as const,
    type: "code-highlighter" as const,
    supportsLanguage: (language: string) => languages.has(resolve(language)),
    getSupportedLanguages: () => Array.from(languages) as ReturnType<CodeHighlighterPlugin["getSupportedLanguages"]>,
    getThemes: () => themes,
    highlight,
    release: (growing: Growing) => void open.delete(growing),
  };
}
