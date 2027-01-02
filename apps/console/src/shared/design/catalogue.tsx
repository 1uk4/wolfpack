"use client";
// The design catalogue: every shared/ui part with its variants and states, on one full-width page (#/design). Dev and preview only (enabled.ts).
// Add a section here in the same commit as each new primitive.
import type { ReactNode } from "react";
import { ListRow, Page, PageBody, Section, TreeRow } from "../ui/layout";
import { Plus } from "lucide-react";
import { GoogleSetupDemo } from "../../systems/pack/views/connections/google-demo";
import { HelperScreensDemo } from "../../systems/pack/views/connections/helper-screens-demo";
import { GoogleServiceDemo } from "../../systems/pack/views/connections/google-service-demo";
import { PageLoader } from "../ui/page-loader";
import { ProgressRing } from "../ui/progress-ring";
import { WorkingShimmer } from "../ui/working-shimmer";
import { BusyButton } from "../ui/busy-button";
import { Button, IconButton } from "../ui/button";
import { ButtonGroup } from "../ui/button-group";
import { useState } from "react";
import { Slider, Switch } from "../ui/controls";
import { Input, Select } from "../ui/form";
import { Tabs } from "../ui/tabs";
import { Badge, StatusDot } from "../ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";
import { Separator } from "../ui/separator";
import { SidePanel } from "../ui/side-panel";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { ToolAskGallery } from "../tool-ask/gallery";
import { EmptyPage, EmptyState, ErrorState, LoadingState } from "../ui/states";

/** One catalogue section: the part's name, a line on when to use it, and its variants/states laid out. */
export function Spec({ name, note, children }: { name: string; note?: string; children: ReactNode }): ReactNode {
  return (
    <section aria-label={name} data-spec={name} className="flex flex-col gap-3 border-b border-border pb-6">
      <header>
        <h2 className="text-lg font-medium">{name}</h2>
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      </header>
      <div className="flex flex-wrap items-start gap-4">{children}</div>
    </section>
  );
}

/** A labelled cell for one variant or state. */
export function Variant({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="flex min-w-40 flex-col gap-2" data-variant={label}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function TabsDemo(): ReactNode {
  const [t, setT] = useState("one");
  const items = [
    { id: "one", label: "Graphs" },
    { id: "two", label: "Prompts" },
    { id: "three", label: "Activity" },
  ];
  return (
    <>
      <Variant label="page">
        <Tabs label="Demo" items={items} value={t} onChange={setT} />
      </Variant>
      <Variant label="compact">
        <Tabs label="Demo compact" compact items={items} value={t} onChange={setT} />
      </Variant>
    </>
  );
}

/** A small page (header plus body) so a panel's attachment to the edge it opens from is visible. Desktop: docked on the right; phone: a sheet on the bottom edge. */
function PanelFrame(): ReactNode {
  const [open, setOpen] = useState(true);
  const [phone, setPhone] = useState(false);
  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center gap-2">
        <ButtonGroup>
          <Button variant={phone ? "outline" : "secondary"} size="sm" onClick={() => setPhone(false)}>
            Desktop
          </Button>
          <Button variant={phone ? "secondary" : "outline"} size="sm" onClick={() => setPhone(true)}>
            Phone
          </Button>
        </ButtonGroup>
        <Button variant="outline" size="sm" onClick={() => setOpen(true)} disabled={open}>
          Open panel
        </Button>
      </div>
      <div
        data-testid="panel-frame"
        className={`relative mx-auto flex h-80 w-full overflow-hidden rounded-md border border-border bg-background ${phone ? "max-w-[390px]" : ""}`}
      >
        {/* The page header spans only the area left of a docked panel; the panel runs the full height beside it, so their bottom borders are one line. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-(--header-h) shrink-0 items-center border-b border-border px-4 text-sm font-medium">Page header</div>
          <div className="min-h-0 flex-1 p-4 text-sm text-muted-foreground">Page body</div>
        </div>
        {phone ? (
          <SidePanel open={open} onClose={() => setOpen(false)} title="Sheet" layout="bottom" contained>
            Anchored to the bottom edge, with a grabber and a backdrop.
          </SidePanel>
        ) : (
          <SidePanel open={open} onClose={() => setOpen(false)} title="Panel" layout="side">
            Docked: full height, flush right, one left border.
          </SidePanel>
        )}
      </div>
    </div>
  );
}

function Overlays(): ReactNode {
  return (
    <>
      <Variant label="Collapsible">
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button variant="outline" size="sm">
              Toggle
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2 text-sm">Folded content</CollapsibleContent>
        </Collapsible>
      </Variant>
      <Variant label="Tooltip">
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="sm">
                Hover or focus
              </Button>
            </TooltipTrigger>
            <TooltipContent>Opens after a short rest</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </Variant>
      <Variant label="Separator">
        <div className="w-40">
          <Separator />
        </div>
      </Variant>
    </>
  );
}

function MotionDemo(): ReactNode {
  const [on, setOn] = useState(() => (typeof document === "undefined" ? true : document.documentElement.dataset.motion !== "off"));
  return (
    <Variant label="Motion (live: sets data-motion on the page, not saved)">
      <Switch
        row
        label="Motion"
        checked={on}
        onCheckedChange={(v) => {
          setOn(v);
          document.documentElement.dataset.motion = v ? "on" : "off";
        }}
      />
      <LoadingState />
    </Variant>
  );
}

function Controls(): ReactNode {
  const [on, setOn] = useState(true);
  const [n, setN] = useState(40);
  return (
    <>
      <Variant label="Switch on/off">
        <Switch label="Live" checked={on} onCheckedChange={setOn} />
      </Variant>
      <Variant label="Switch row">
        <Switch row label="Session names in serif" checked={on} onCheckedChange={setOn} />
      </Variant>
      <Variant label="Switch disabled">
        <Switch label="Off" checked disabled onCheckedChange={() => {}} />
      </Variant>
      <Variant label="Slider">
        <Slider label="Spread" min={0} max={100} value={n} onChange={setN} />
      </Variant>
      <Variant label="Input">
        <Input placeholder="Type here" />
      </Variant>
      <Variant label="Select">
        <Select defaultValue="a">
          <option value="a">Option A</option>
          <option value="b">Option B</option>
        </Select>
      </Variant>
    </>
  );
}

export function DesignCatalogue(): ReactNode {
  return (
    <div className="flex w-full flex-col gap-6 p-4 md:p-6" data-testid="design-catalogue">
      <h1 className="text-xl font-medium">Design catalogue</h1>
      <Spec name="States" note="Loading, empty and error: one set for every list and pane.">
        <Variant label="loading">
          <LoadingState />
        </Variant>
        <Variant label="empty">
          <EmptyState title="Nothing here" hint="Items you add show up here." />
        </Variant>
        <Variant label="error">
          <ErrorState message="Could not load." onRetry={() => {}} />
        </Variant>
      </Spec>
      <Spec name="Page, PageBody, Section" note="Full width; `reading` caps long text at 72ch.">
        <Variant label="PageBody">
          <Page>
            <PageBody className="border border-border p-2">Fills the width</PageBody>
          </Page>
        </Variant>
        <Variant label="PageBody reading">
          <PageBody reading className="border border-border p-2">
            Reading text stops at about 72ch.
          </PageBody>
        </Variant>
        <Variant label="Section">
          <Section title="Machines">
            <ListRow title="host-a" detail="online" />
          </Section>
        </Variant>
      </Spec>
      <Spec name="ListRow, TreeRow" note="Header plus indent; children do not repeat the parent.">
        <Variant label="tree, expanded">
          <TreeRow level={0} header="Feature" expanded>
            <TreeRow level={1} header="Task one" />
            <ListRow title="Plain row" detail="detail" />
          </TreeRow>
        </Variant>
        <Variant label="tree, collapsed">
          <TreeRow level={0} header="Feature" expanded={false}>
            <ListRow title="hidden" />
          </TreeRow>
        </Variant>
      </Spec>
      <Spec name="Button, IconButton, BusyButton, ButtonGroup" note="Compact on desktop, 44px hit area on a phone. Busy shows a spinner and disables.">
        {(["default", "secondary", "outline", "ghost", "destructive", "link"] as const).map((v) => (
          <Variant key={v} label={v}>
            <Button variant={v}>Button</Button>
          </Variant>
        ))}
        <Variant label="sizes">
          <div className="flex items-center gap-2">
            <Button size="xs">xs</Button>
            <Button size="sm">sm</Button>
            <Button>default</Button>
            <Button size="lg">lg</Button>
          </div>
        </Variant>
        <Variant label="disabled">
          <Button disabled>Disabled</Button>
        </Variant>
        <Variant label="IconButton">
          <IconButton label="Add" title="Add">
            <Plus />
          </IconButton>
        </Variant>
        <Variant label="BusyButton busy">
          <BusyButton busy>Saving</BusyButton>
        </Variant>
        <Variant label="BusyButton idle">
          <BusyButton busy={false}>Save</BusyButton>
        </Variant>
        <Variant label="ButtonGroup">
          <ButtonGroup>
            <Button variant="outline">One</Button>
            <Button variant="outline">Two</Button>
            <Button variant="outline">Three</Button>
          </ButtonGroup>
        </Variant>
      </Spec>
      <Spec name="Input, Switch, Slider, Select" note="Label and value on one line, control below. Slider: 14px thumb, 4px track, 44px hit area on touch.">
        <Controls />
      </Spec>
      <Spec name="Tabs" note="One implementation for the prompts and activity tab looks. Arrow keys move between tabs.">
        <TabsDemo />
      </Spec>
      <Spec name="Collapsible, Tooltip, Separator">
        <Overlays />
      </Spec>
      <Spec
        name="SidePanel, Sheet"
        note="Panels attach to the edge they open from. Desktop: docked, full height, same surface as the page, header row as tall as the page header. Phone: a bottom sheet with rounded top corners, a grabber and a backdrop. With a tab row as `header` the tabs replace the title text (desktop) or sit fixed under the sheet title (phone, 70dvh, only the body scrolls)."
      >
        <PanelFrame />
      </Spec>
      <Spec name="Badge, StatusDot" note="Status colours come from the --status-* tokens.">
        {(["online", "offline", "attention", "error"] as const).map((t) => (
          <Variant key={t} label={t}>
            <div className="flex items-center gap-2">
              <StatusDot tone={t} />
              <Badge tone={t}>{t}</Badge>
            </div>
          </Variant>
        ))}
        <Variant label="neutral mono">
          <Badge mono>stage</Badge>
        </Variant>
      </Spec>
      <Spec name="EmptyPage" note="The whole-page empty state; the same file as the blocks above.">
        <EmptyPage title="Nothing here" note="Add the first item." />
      </Spec>
      <Spec name="WorkingShimmer" note="A light band over the wolf mark (and the working text) while the wolf works; idle is a dim solid mark.">
        <Variant label="working, avatar">
          <WorkingShimmer color="#60a5fa" label="working…" />
        </Variant>
        <Variant label="idle, avatar">
          <WorkingShimmer color="#60a5fa" working={false} label="idle" />
        </Variant>
        <Variant label="inline 13px">
          <WorkingShimmer color="#86efac" size="inline" label="working…" />
        </Variant>
        <Variant label="large">
          <WorkingShimmer color="#86efac" size="large" />
        </Variant>
      </Spec>
      <Spec name="ProgressRing" note="Static green ring around an avatar; nothing at 0 total. Pair with WorkingShimmer inside.">
        <Variant label="0 of 9">
          <ProgressRing done={0} total={9}>
            <WorkingShimmer color="#60a5fa" working={false} />
          </ProgressRing>
        </Variant>
        <Variant label="3 of 9">
          <ProgressRing done={3} total={9}>
            <WorkingShimmer color="#60a5fa" working={false} />
          </ProgressRing>
        </Variant>
        <Variant label="9 of 9">
          <ProgressRing done={9} total={9}>
            <WorkingShimmer color="#60a5fa" working={false} />
          </ProgressRing>
        </Variant>
        <Variant label="3 of 9 + shimmer">
          <ProgressRing done={3} total={9}>
            <WorkingShimmer color="#60a5fa" />
          </ProgressRing>
        </Variant>
      </Spec>
      <Spec name="PageLoader" note="The logo traces itself, then fills. Page or panel with a caption; 24px inline.">
        <Variant label="page">
          <PageLoader label="Loading threads" caption="Loading threads…" />
        </Variant>
        <Variant label="inline">
          <PageLoader inline label="Loading task" caption="Loading task…" />
        </Variant>
      </Spec>
      <Spec name="GoogleSetup" note="Connections > Google, steps 1 to 3, with example data. Nothing is sent.">
        <GoogleSetupDemo />
      </Spec>
      <Spec name="Google connection" note="The service screen, sign-in and disconnect for Google, with example data. Nothing is sent.">
        <GoogleServiceDemo />
      </Spec>
      <Spec name="Locked helper" note="Connections with the key in the locked helper, every state, with example data. Nothing is sent.">
        <HelperScreensDemo />
      </Spec>
      <Spec name="Motion setting" note="Settings > Appearance > Motion, default on; overrides the OS reduced-motion flag.">
        <MotionDemo />
      </Spec>
      <ToolAskGallery />
    </div>
  );
}
