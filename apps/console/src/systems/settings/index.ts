import { Settings } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { SettingsPage } from "./views";
import { AppearanceSection } from "./views/appearance";
import { KeyboardSection } from "./views/keyboard";
import { HubSection } from "./views/hub";
import { PaneWidthsSection } from "./views/pane-widths";
import { ModelsSection } from "./views/models";
import { PromptsSection } from "./views/prompts";
import { PromptViewerReader } from "./views/prompt-viewer";
import { WolvesSection } from "./views/wolves";

export default defineSystem({
	id: "settings",
	label: "Settings",
	required: true,
	routes: [{ id: "settings", path: "/settings", title: "Settings", view: SettingsPage, pane: WIDE }],
	links: {
		index: () => hashRoute("/settings"),
		/** `id` is `<systemId>.<sectionId>`. */
		section: (id: string) => hashRoute("/settings", { section: id }),
	},
	nav: [{ label: "Settings", icon: Settings, route: "settings", group: "settings" }],
	palette: [{ id: "open-settings", label: "Open Settings", route: "settings" }],
	topics: [],
	consumes: [],
	slots: { "viewer.reader": PromptViewerReader },
	settings: [
		{ id: "appearance", title: "Appearance", order: 0, view: AppearanceSection },
		{ id: "keyboard", title: "Keyboard", order: 10, view: KeyboardSection },
		{ id: "models", title: "Models", order: 20, view: ModelsSection },
		{ id: "wolves", title: "Wolves", order: 30, view: WolvesSection },
		{ id: "prompts", title: "Prompts", order: 40, view: PromptsSection },
		{ id: "pane-widths", title: "Pane widths", order: 15, view: PaneWidthsSection },
		{ id: "hub", title: "Hub", order: 50, view: HubSection },
	],
});
