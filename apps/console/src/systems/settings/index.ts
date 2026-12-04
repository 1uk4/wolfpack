import { Settings } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { SettingsPage } from "./views";
import { AppearanceSection } from "./views/appearance";
import { KeyboardSection } from "./views/keyboard";
import { ModelsSection } from "./views/models";

export default defineSystem({
	id: "settings",
	label: "Settings",
	required: true,
	routes: [{ id: "settings", path: "/settings", title: "Settings", view: SettingsPage }],
	links: {
		index: () => hashRoute("/settings"),
		/** `id` is `<systemId>.<sectionId>`. */
		section: (id: string) => hashRoute("/settings", { section: id }),
	},
	nav: [{ label: "Settings", icon: Settings, route: "settings" }],
	palette: [{ id: "open-settings", label: "Open Settings", route: "settings" }],
	topics: [],
	consumes: [],
	settings: [
		{ id: "appearance", title: "Appearance", order: 0, view: AppearanceSection },
		{ id: "keyboard", title: "Keyboard", order: 10, view: KeyboardSection },
		{ id: "models", title: "Models", order: 20, view: ModelsSection },
	],
});
