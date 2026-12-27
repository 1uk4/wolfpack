"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
// Settings > Appearance: background, reading font and the other reading-surface choices, each saved on its own.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { StateBlock } from "../../../shared/ui/page";
import { useConsoleSettings, useSaveAppearance } from "../hooks";
import { DEFAULT_SIZE, DEFAULT_WEIGHT, parseHex, parseSize, parseWeight, type Parsed } from "../model/appearance";
import { readAppearance, type ConsoleSettings } from "../model/console-settings";
import { DEFAULT_FAMILY, fontFooter, listFonts, type FontList } from "../model/fonts";
import { CommitInput, OfflineNote, SelectBox, SettingsRow, Toggle, useRowSaves } from "./controls";
import { SearchMenu, type MenuItem } from "./search-menu";

const DEFAULT_BG = "#0f141a";
const DEFAULT_ITEM: MenuItem = { key: "", label: DEFAULT_FAMILY, tag: "default" };

export function AppearanceSection(): ReactNode {
  const writes = useWritesEnabled();
  const load = loadOf(useConsoleSettings());
  const save = useSaveAppearance();
  const saves = useRowSaves();
  const [latest, setLatest] = useState<ConsoleSettings | null>(null);
  const [fonts, setFonts] = useState<FontList | null>(null);
  const fontsAsked = useRef(false);

  useEffect(() => {
    if (load.status === "ready") setLatest((s) => s ?? load.data);
  }, [load]);

  if (load.status === "loading" || load.status === "idle") return <StateBlock kind="loading" text="Loading appearance…" />;
  if (load.status === "error") return <StateBlock kind="error" text={friendlyLoadError({ code: load.code, message: load.message }, "this page")} />;

  const a = readAppearance(latest ?? load.data);
  const off = !writes;

  const write = (row: string, key: string, value: unknown) =>
    saves.run(row, async () => {
      setLatest(await unwrap(save.run({ patch: { [key]: value } })));
    });
  const commit =
    <T,>(row: string, key: string, parse: (s: string) => Parsed<T>) =>
    (text: string) => {
      const r = parse(text);
      if (!r.ok) {
        saves.fail(row, r.error);
        return;
      }
      return write(row, key, r.value);
    };
  const loadFonts = () => {
    if (fontsAsked.current) return;
    fontsAsked.current = true;
    void listFonts(window as never).then(setFonts);
  };

  const fontItems: MenuItem[] = (fonts?.families ?? []).map((f) => ({ key: f, label: f, checked: f === a.fontFamily }));
  const size = a.proseFontSize;

  return (
    <div className="pb-6">
      <OfflineNote offline={off} />
      <SettingsGroup>
        <SettingsRow label="Background" hint={`Empty = ${a.background ?? DEFAULT_BG}`} pending={saves.pending("Background")} error={saves.error("Background")}>
          <CommitInput
            label="Background"
            saved={a.background ?? ""}
            placeholder={DEFAULT_BG}
            disabled={off}
            onCommit={commit("Background", "background", parseHex)}
          />
        </SettingsRow>
        <SettingsRow label="Reading font" hint="Choose from your installed fonts" pending={saves.pending("Reading font")} error={saves.error("Reading font")}>
          <SearchMenu
            ariaLabel="Reading font"
            triggerLabel={a.fontFamily ?? DEFAULT_FAMILY}
            placeholder="Search fonts…"
            leading={[{ ...DEFAULT_ITEM, checked: a.fontFamily === null }]}
            items={fontItems}
            loading={fonts === null}
            footer={fonts ? fontFooter(fonts.source) : undefined}
            allowCustom
            disabled={off}
            onOpen={loadFonts}
            onPick={(key, custom) => void write("Reading font", "fontFamily", custom ?? (key === "" ? null : key))}
          />
        </SettingsRow>
        <SettingsRow
          label="Reading font size"
          hint={`${size ?? DEFAULT_SIZE}px`}
          pending={saves.pending("Reading font size")}
          error={saves.error("Reading font size")}
        >
          <CommitInput
            label="Reading font size"
            inputMode="numeric"
            saved={size === null ? "" : String(size)}
            placeholder={String(DEFAULT_SIZE)}
            disabled={off}
            onCommit={commit("Reading font size", "proseFontSize", parseSize)}
          />
        </SettingsRow>
        <SettingsRow label="Session names in serif" pending={saves.pending("Session names in serif")} error={saves.error("Session names in serif")}>
          <Toggle
            label="Session names in serif"
            on={a.sessionNameSerif}
            disabled={off}
            onChange={(next) => void write("Session names in serif", "sessionNameSerif", next)}
          />
        </SettingsRow>
        <SettingsRow label="Motion" hint="Animations on. Off follows a calmer, still style." pending={saves.pending("Motion")} error={saves.error("Motion")}>
          <Toggle label="Motion" on={a.motion} disabled={off} onChange={(next) => void write("Motion", "motion", next)} />
        </SettingsRow>
        <SettingsRow
          label="Heading weight"
          hint={String(a.headingWeight ?? DEFAULT_WEIGHT)}
          pending={saves.pending("Heading weight")}
          error={saves.error("Heading weight")}
        >
          <CommitInput
            label="Heading weight"
            inputMode="numeric"
            saved={a.headingWeight === null ? "" : String(a.headingWeight)}
            placeholder={String(DEFAULT_WEIGHT)}
            disabled={off}
            onCommit={commit("Heading weight", "headingWeight", parseWeight)}
          />
        </SettingsRow>
        <SettingsRow label="Bold colour" hint="Empty = same as text" pending={saves.pending("Bold colour")} error={saves.error("Bold colour")}>
          <CommitInput
            label="Bold colour"
            saved={a.boldColor ?? ""}
            placeholder="same as text"
            disabled={off}
            onCommit={commit("Bold colour", "boldColor", parseHex)}
          />
        </SettingsRow>
        <SettingsRow label="Italic colour" hint="Empty = same as text" pending={saves.pending("Italic colour")} error={saves.error("Italic colour")}>
          <CommitInput
            label="Italic colour"
            saved={a.italicColor ?? ""}
            placeholder="same as text"
            disabled={off}
            onCommit={commit("Italic colour", "italicColor", parseHex)}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
