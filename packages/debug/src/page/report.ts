import { html } from "./html.js";
import { reportOf } from "./model.js";
import { text } from "./text.js";

export const renderReport = (runs: string[], format: "html" | "text"): string => (format === "html" ? html : text)(reportOf(runs));
