"use client";
// Settings > Appearance: the `appearance` object of the hub pref `console.settings`. Each commit reads the stored object, changes the fields,
// and writes it back; the page shows the value the save produced. The applier (shell-mounted) applies it to the page.
import { useEffect, useState, type ReactNode } from "react";
import { useRuntime, useWritesEnabled } from "../../../shared/app/app";
import { useLoad } from "../../../shared/app/use-load";
import { StateBlock } from "../../../shared/ui/page";
import { readConsoleSettings, saveAppearance } from "../api";
import { parseHex, parseSize, parseWeight, DEFAULT_SIZE, DEFAULT_WEIGHT, type Parsed } from "../model/appearance";
import { MODES, readAppearance, type Appearance, type ConsoleSettings } from "../model/console-settings";
import { fontFooter, listFonts, type FontList } from "../model/fonts";
import { applyThemePreference, type ThemePreference } from "../model/theme-seam";
import { CommitInput, OfflineNote, SectionTitle, SelectBox, SettingsRow, Toggle, useRowSaves } from "./controls";
import { SearchMenu, type MenuItem } from "./search-menu";

const MODE_OPTIONS = MODES.map((m) => ({ value: m, label: m === "system" ? "System" : m === "light" ? "Light" : "Dark" }));
const DEFAULT_FONT: MenuItem = { key: "__default", label: "Default", tag: "default" };

export function AppearanceSection(): ReactNode {
	const rt = useRuntime();
	const writes = useWritesEnabled();
	const { load } = useLoad("settings.console", () => readConsoleSettings(rt.client.prefs), { snapshot: false });
	const [stored, setStored] = useState<ConsoleSettings | null>(null);
	const [fonts, setFonts] = useState<FontList | null>(null);
	const saves = useRowSaves();
	useEffect(() => { if (load.status === "ready") setStored((s) => s ?? load.data); }, [load]);
	if (load.status === "loading" || load.status === "idle") return <StateBlock kind="loading" text="Loading appearance…" />;
	if (load.status === "error") return <StateBlock kind="error" text={load.message} />;
	const a: Appearance = readAppearance(stored ?? load.data);

	const save = (row: string, patch: Record<string, unknown>) =>
		saves.run(row, async () => {
			setStored(await saveAppearance(rt.client.prefs, patch));
			if ("mode" in patch) applyThemePreference((patch.mode as ThemePreference) ?? "system");
		});
	/** Validates a field, then saves it. A refusal shows under the row and writes nothing. */
	const commit = <T,>(row: string, key: string, parse: (s: string) => Parsed<T>) => async (text: string) => {
		const r = parse(text);
		if (!r.ok) { saves.fail(row, r.error); return; }
		await save(row, { [key]: r.value });
	};
	const off = !writes;
	const openFonts = () => { if (!fonts) void listFonts(window as never, "").then(setFonts); };
	const fontItems: MenuItem[] = (fonts?.families ?? []).map((f) => ({ key: f, label: f, checked: f === a.fontFamily }));

	return (
		<div className="pb-6">
			<OfflineNote offline={off} />
			<SectionTitle>Appearance</SectionTitle>
			<SettingsRow label="Mode" hint={a.mode === "light" || a.mode === "dark" ? "Set for this console on the hub." : "Follows the device."} pending={saves.pending("Mode")} error={saves.error("Mode")}>
				<SelectBox label="Mode" value={a.mode ?? "system"} options={MODE_OPTIONS} disabled={off} onChange={(v) => void save("Mode", { mode: v })} />
			</SettingsRow>
			<SettingsRow label="Background" hint="Dark mode only. Empty uses the theme default." pending={saves.pending("Background")} error={saves.error("Background")}>
				<CommitInput label="Background" saved={a.background ?? ""} placeholder="#0f141a" disabled={off} onCommit={commit("Background", "background", parseHex)} />
			</SettingsRow>
			<SettingsRow label="Reading font" hint="The font of reading text." pending={saves.pending("Reading font")} error={saves.error("Reading font")}>
				<SearchMenu
					ariaLabel="Reading font"
					triggerLabel={a.fontFamily ?? "Default"}
					placeholder="Search fonts…"
					items={fontItems}
					leading={[{ ...DEFAULT_FONT, checked: a.fontFamily === null }]}
					loading={fonts === null}
					footer={fonts ? fontFooter(fonts.source) : null}
					allowCustom
					disabled={off}
					onOpen={openFonts}
					onPick={(key, custom) => void save("Reading font", { fontFamily: custom ?? (key === "__default" ? null : key) })}
				/>
			</SettingsRow>
			<SettingsRow label="Reading font size" hint={`${a.proseFontSize ?? DEFAULT_SIZE}px (12 to 24)`} pending={saves.pending("Reading font size")} error={saves.error("Reading font size")}>
				<CommitInput label="Reading font size" saved={a.proseFontSize === null || a.proseFontSize === undefined ? "" : String(a.proseFontSize)} placeholder={String(DEFAULT_SIZE)} inputMode="numeric" disabled={off} onCommit={commit("Reading font size", "proseFontSize", parseSize)} />
			</SettingsRow>
			<SettingsRow label="Session names in serif" pending={saves.pending("Session names in serif")} error={saves.error("Session names in serif")}>
				<Toggle label="Session names in serif" on={a.sessionNameSerif !== false} disabled={off} onChange={(v) => void save("Session names in serif", { sessionNameSerif: v })} />
			</SettingsRow>
			<SettingsRow label="Heading weight" hint={`${a.headingWeight ?? DEFAULT_WEIGHT} (100 to 900)`} pending={saves.pending("Heading weight")} error={saves.error("Heading weight")}>
				<CommitInput label="Heading weight" saved={a.headingWeight === null || a.headingWeight === undefined ? "" : String(a.headingWeight)} placeholder={String(DEFAULT_WEIGHT)} inputMode="numeric" disabled={off} onCommit={commit("Heading weight", "headingWeight", parseWeight)} />
			</SettingsRow>
			<SettingsRow label="Bold colour" hint="Empty is the same as the text." pending={saves.pending("Bold colour")} error={saves.error("Bold colour")}>
				<CommitInput label="Bold colour" saved={a.boldColor ?? ""} placeholder="same as text" disabled={off} onCommit={commit("Bold colour", "boldColor", parseHex)} />
			</SettingsRow>
			<SettingsRow label="Italic colour" hint="Empty is the same as the text." pending={saves.pending("Italic colour")} error={saves.error("Italic colour")}>
				<CommitInput label="Italic colour" saved={a.italicColor ?? ""} placeholder="same as text" disabled={off} onCommit={commit("Italic colour", "italicColor", parseHex)} />
			</SettingsRow>
		</div>
	);
}
