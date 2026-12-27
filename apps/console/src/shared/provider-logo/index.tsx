// A provider's small monochrome mark (work-wolfpack-HCuz3CM), tinted with the text colour. Decorative: the name always sits beside it.
// Takes a provider id (or its registry entry) so cards and the model picker share it; no logo = a generic plug glyph.
import { Plug } from "lucide-react";
import { PROVIDERS, type ProviderLogoData } from "@wolfpack/client/browser";

export function ProviderLogo({ provider, size = 16 }: { provider: string | { id: string; logo?: ProviderLogoData }; size?: number }) {
  const id = typeof provider === "string" ? provider : provider.id;
  const logo = typeof provider === "string" ? undefined : provider.logo;
  const found = logo ?? (PROVIDERS.find((p) => p.id === id) as { logo?: ProviderLogoData } | undefined)?.logo;
  if (!found) return <Plug aria-hidden="true" width={size} height={size} className="shrink-0" data-provider-logo="generic" />;
  return (
    <svg aria-hidden="true" viewBox={found.viewBox} width={size} height={size} fill="currentColor" className="shrink-0" data-provider-logo={id}>
      <path d={found.path} />
    </svg>
  );
}
