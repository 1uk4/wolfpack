import type { LimitReading } from "@wolfpack/protocol";

export interface WolfLimitsSource {
  names(): string[];
  limits(wolf: string): Promise<LimitReading[]>;
}
