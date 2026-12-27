/**
 * A readable JSON-Schema-like rendering of a zod 4 schema (zod-to-json-schema is not a dependency of this package). Read-only
 * display of the "locked output contract" of a pipeline prompt: not used to validate anything.
 */
type Def = { type?: string; [k: string]: any };
type ZodLike = {
  def: Def;
  description?: string;
  minLength?: number | null;
  maxLength?: number | null;
  minValue?: number | null;
  maxValue?: number | null;
  isInt?: boolean;
};

const SAFE = Number.MAX_SAFE_INTEGER;
/** zod 4 gives `.int()` safe-integer bounds; they are not a limit the author wrote. */
const bound = (n: number | null | undefined): number | undefined =>
  n === null || n === undefined || !Number.isFinite(n) || Math.abs(n) === SAFE ? undefined : n;
const set = (o: Record<string, unknown>, k: string, v: unknown) => {
  if (v !== undefined) o[k] = v;
};

export function zodContract(schema: unknown): unknown {
  const z = schema as ZodLike;
  const d = z.def;
  const withDoc = (o: Record<string, unknown>) => (z.description ? { ...o, description: z.description } : o);
  switch (d.type) {
    case "string": {
      const out: Record<string, unknown> = { type: "string" };
      set(out, "minLength", z.minLength ?? undefined);
      set(out, "maxLength", z.maxLength ?? undefined);
      return withDoc(out);
    }
    case "number": {
      const out: Record<string, unknown> = { type: z.isInt ? "integer" : "number" };
      set(out, "minimum", bound(z.minValue));
      set(out, "maximum", bound(z.maxValue));
      return withDoc(out);
    }
    case "boolean":
      return withDoc({ type: "boolean" });
    case "literal":
      return withDoc({ const: (d.values as unknown[])[0] });
    case "enum":
      return withDoc({ enum: Object.values(d.entries as object) });
    case "array":
      return withDoc({ type: "array", items: zodContract(d.element) });
    case "record":
      return withDoc({ type: "object", additionalProperties: zodContract(d.valueType) });
    case "optional":
    case "default":
    case "prefault":
    case "catch":
      return zodContract(d.innerType);
    case "nullable":
      return { anyOf: [zodContract(d.innerType), { type: "null" }] };
    case "pipe":
      return zodContract(pipeInner(d));
    case "union":
      return { anyOf: (d.options as unknown[]).map(zodContract) };
    case "object": {
      const shape = d.shape as Record<string, ZodLike>;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = zodContract(v);
        if (!isOptional(v)) required.push(k);
      }
      return withDoc({ type: "object", properties, required });
    }
    default:
      return {};
  }
}

/** A pipe is a transform or preprocess around a schema: the contract is the schema side. */
function pipeInner(d: Def): ZodLike {
  return (d.in as ZodLike).def.type === "transform" ? (d.out as ZodLike) : (d.in as ZodLike);
}

function isOptional(z: ZodLike): boolean {
  const t = z.def.type;
  if (t === "optional" || t === "default" || t === "prefault") return true;
  if (t === "nullable") return isOptional(z.def.innerType as ZodLike);
  if (t === "pipe") return isOptional(pipeInner(z.def));
  return false;
}

/** The pretty-printed contract. */
export function contractText(schema: unknown): string {
  return JSON.stringify(zodContract(schema), null, 2);
}
