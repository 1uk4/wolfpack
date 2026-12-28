"use client";
// A loop's model: its own pick, or the wolf's default (null). Used by the loop editor, and its name by the panel and the wizard's review.
import type { ReactNode } from "react";
import { ModelPicker, ModelSelectTrigger } from "../../../shared/chat-bar/model-picker";
import { wolfDefault } from "../../../shared/chat-bar/model-picker-rules";
import { useModelCatalog, useWolfSettingsView } from "../../../shared/query/frame-hooks";
import { Button } from "../../../shared/ui/button";
import { useIsWide } from "../../../shared/ui/use-media";
import type { LoopModel } from "../model";

/** A loop's thread is made with the default thread settings, so it runs the wolf's main tier. */
const LOOP_TIER = "main";

const nameIn = (rows: readonly { provider: string; id: string; label: string }[], ref: LoopModel) =>
  rows.find((r) => r.provider === ref.provider && r.id === ref.id)?.label ?? ref.id;

/** The readable name of a pick; its id until the catalog answers. Undefined without a pick. */
export function useModelName(wolf: string | undefined, pick: LoopModel | null | undefined): string | undefined {
  const { data } = useModelCatalog(wolf);
  return pick ? nameIn(data ?? [], pick) : undefined;
}

interface Props {
  wolf?: string | undefined;
  value: LoopModel | null;
  onChange: (model: LoopModel | null) => void;
  disabled?: boolean;
}

export function ModelRow(props: Props): ReactNode {
  return props.wolf ? <WolfModelRow {...props} wolf={props.wolf} /> : <Row {...props} dflt={null} />;
}

/** The settings are read per wolf; while the wolf is out of reach they fail and the default is simply unnamed. */
function WolfModelRow(props: Props & { wolf: string }): ReactNode {
  const settings = useWolfSettingsView(props.wolf);
  return <Row {...props} dflt={wolfDefault(undefined, settings.data, LOOP_TIER)} />;
}

function Row({ wolf, value, onChange, disabled = false, dflt }: Props & { dflt: LoopModel | null }): ReactNode {
  const catalog = useModelCatalog(wolf);
  const phone = !useIsWide();
  const models = catalog.data ?? [];
  // An unreachable default is offered as the plain "Wolf default" row, so going back to it never depends on the machine.
  const unreachable = models.some((r) => r.provider === dflt?.provider && r.id === dflt.id && r.reachable === false);
  const name = value ? nameIn(models, value) : dflt ? `Default · ${nameIn(models, dflt)}` : "Wolf default";
  return (
    <div className="flex flex-col items-start gap-1 [&>button]:w-full">
      <ModelPicker
        models={models}
        value={value}
        onChange={onChange}
        wolfDefault={{ model: unreachable ? null : dflt }}
        phone={phone}
        disabled={disabled}
        trigger={({ open, toggle }) => <ModelSelectTrigger label="Model" name={name} open={open} toggle={toggle} disabled={disabled} />}
      />
      {catalog.error && !catalog.data ? (
        <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
          Could not load the model list
          <Button type="button" variant="ghost" size="sm" onClick={() => void catalog.refresh()}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}
