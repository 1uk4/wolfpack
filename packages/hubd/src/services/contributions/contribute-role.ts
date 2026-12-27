/**
 * The one contribute check (work-wolfpack-IpSnn6G, design 09 §5). A wolf may contribute to a workspace (KB domain) when the registry
 * lists it, it is not retired, and it is granted that domain. Used by the HTTP route and the link `contribute` frames (a crawl release
 * posts through the route) at submit time, and by the curator at intake when it takes the item: a role lost in between parks the item.
 * An operator (owner) token is never refused. The role table proper is F6's; until it lands the registry grant is the role.
 */
import { roleCan, type WolfRole } from "@wolfpack/protocol";

export interface RegistryWolf {
  name: string;
  status?: string;
  /** The wolf's role per workspace (pack.yaml). Contributing needs the write-items permission of the role table (decision 0027). */
  roles?: Readonly<Record<string, WolfRole>>;
}

/** Why `wolf` may not contribute to `domain`, or undefined when it may. */
export function contributeRefusal(lookup: (wolf: string) => RegistryWolf | undefined, wolf: string, domain: string): string | undefined {
  const who = JSON.stringify(wolf.slice(0, 40));
  const w = lookup(wolf);
  if (!w) return `wolf ${who} is not in the registry`;
  if (w.status === "retired") return `wolf ${who} is retired`;
  // No domains granted is NO access (as for reads: readableDomains, requireKbDomain), never "all".
  const role = w.roles && Object.hasOwn(w.roles, domain) ? w.roles[domain] : undefined;
  if (role === undefined || !roleCan(role, "write-items")) return `wolf ${who} has no contribute role on workspace ${JSON.stringify(domain.slice(0, 60))}`;
  return undefined;
}
