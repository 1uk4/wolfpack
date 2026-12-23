import { defineSystem } from "../../shared/manifest";

/** The Workspace system has no page of its own: Pack → Domains is the workspace UI. The module stays so the manifest list is unchanged. */
export default defineSystem({
  id: "workspace",
  label: "Workspace",
  required: false,
  routes: [],
  links: {},
  nav: [],
  palette: [],
  topics: [],
  consumes: [],
});
