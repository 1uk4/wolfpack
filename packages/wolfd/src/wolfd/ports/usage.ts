/**
 * The usage ledger as wolfd services see it. Services import this interface only; `adapters/usage.ts` builds it on `@wolfpack/usage`.
 * Only the methods wolfd uses today. Types only; the type imports are usage's own contract types (no runtime import).
 */
import type {
  ConvThreadMap,
  MessageContext,
  PiAssistantMessage,
  PriceTable,
  StampRegistry,
  UsageBackfillSource,
  UsageEvent,
  UsageIngestCall,
  UsageIngester,
  UsageIngesterOptions,
  WolfUsage,
} from "@wolfpack/usage";

export type { PiAssistantMessage, PriceTable, StampRegistry, UsageBackfillSource, UsageEvent, UsageIngestCall };

export interface UsagePort {
  /** A debounced, fire-and-forget ingester of this wolf's den into the ledger. */
  createIngester(o: UsageIngesterOptions): UsageIngester;
  /** The pack's `usage.prices` from WOLFPACK_USAGE_PRICES; undefined when absent or unreadable (logged). */
  priceOverrideFromEnv(env: NodeJS.ProcessEnv, log: (line: string) => void): PriceTable | undefined;
  /** Mirrored VPS hosts under a wolves root. */
  mirroredHosts(wolvesRoot: string): string[];
  /** Turn-boundary stamps (ADR 0018). */
  createStampRegistry(o: { file: string }): StampRegistry;
  /** The conversation -> thread map (ADR 0039) and its file in a den. */
  createConvThreadMap(o: { file: string }): ConvThreadMap;
  convThreadsFile(den: string): string;
  machineId(env?: NodeJS.ProcessEnv): string;
  summarizeWolf(ledgerDir: string, o: { wolf: string; machine: string; ownMachine?: string; priceOverride?: PriceTable }): Promise<WolfUsage>;
  /** One parsed ledger line as an event, or undefined when it is not one. */
  parseEvent(raw: unknown, override?: PriceTable): UsageEvent | undefined;
  defaultLedgerDir(): string;
  eventFromMessage(m: PiAssistantMessage, ctx: MessageContext): UsageEvent | undefined;
  appendEvent(den: string, event: UsageEvent): void;
}
