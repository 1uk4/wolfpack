import type { ServiceRow } from "./service-rows";

export const POSTHOG_ROWS_CAPTURED = "2026-12-29";

export const POSTHOG_ROWS: readonly ServiceRow[] = [
  {
    id: "dashboards",
    label: "Read dashboards",
    reads: "The names, descriptions and tags of your dashboards and dashboard templates, and who made them.",
    tools: ["dashboards-get-all", "dashboard-templates-list"],
  },
  {
    id: "insights",
    label: "Read insights",
    reads: "The names, descriptions and owners of your saved insights, without their results.",
    tools: ["insights-list"],
  },
  {
    id: "feature-flags",
    label: "Read feature flags",
    reads: "Which feature flags exist, whether they are on and how widely they are rolled out.",
    tools: ["feature-flag-get-all", "feature-flags-status-retrieve", "feature-flags-bulk-keys-retrieve"],
  },
  {
    id: "projects",
    label: "Read project names",
    reads: "The names of the organisations and projects your key can open.",
    tools: ["projects-get", "organizations-get", "organizations-list"],
  },
  {
    id: "questions",
    label: "Run questions on your data",
    reads: "Totals on website traffic and speed, retention, and returning or repeat use, but not trend charts or funnels.",
    tools: [
      "query-web-overview",
      "query-web-stats",
      "query-web-vitals",
      "web-analytics-weekly-digest",
      "query-retention",
      "query-lifecycle",
      "query-stickiness",
    ],
  },
];
