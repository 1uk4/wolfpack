import { useHashQuery } from "../../../../shared/shell/route-seam";
import { demoScenario } from "../../model/connections";

export function useDemo(): string | null {
  return demoScenario(useHashQuery());
}
