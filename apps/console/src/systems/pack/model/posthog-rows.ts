import type { ServiceRow } from "./service-rows";

export const POSTHOG_ROWS: readonly ServiceRow[] = [
  {
    id: "dashboards",
    label: "Read dashboards",
    reads: "The names, descriptions and tags of your dashboards and the templates available to you. May include teammates' names.",
    tools: ["dashboards-get-all", "dashboard-templates-list"],
  },
  {
    id: "insights",
    label: "Read insights",
    reads: "The names, descriptions, tags, dashboards and alerts of your saved insights, without their results. May include teammates' names.",
    tools: ["insights-list"],
  },
  {
    id: "feature-flags",
    label: "Read feature flags",
    reads: "Which feature flags exist, whether they are on, when they were last used and how widely they are rolled out. May include teammates' names.",
    tools: ["feature-flag-get-all", "feature-flags-status-retrieve", "feature-flags-bulk-keys-retrieve"],
  },
  {
    id: "projects",
    label: "Read project names",
    reads: "Your organisations, your role in them, and the current organisation's projects.",
    tools: ["projects-get", "organizations-get", "organizations-list"],
  },
  {
    id: "traffic-digest",
    label: "Read the weekly traffic digest",
    reads: "A summary of recent website traffic, with top pages, sources and goals.",
    tools: ["web-analytics-weekly-digest"],
  },
  {
    id: "charts",
    label: "Ask for charts and totals (can look up one person)",
    reads: "Trends, funnels, retention, returning use, and website traffic and speed.",
    warning: "A wolf can narrow these to a single person, and results can include emails.",
    tools: [
      "query-trends",
      "query-funnel",
      "query-retention",
      "query-lifecycle",
      "query-stickiness",
      "query-web-overview",
      "query-web-stats",
      "query-web-vitals",
    ],
  },
];
