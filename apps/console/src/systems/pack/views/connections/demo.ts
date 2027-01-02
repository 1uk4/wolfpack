import { useContext } from "react";
import { useHashQuery } from "../../../../shared/shell/route-seam";
import { ConnectionsStandIn } from "../../hooks";
import { demoScenario } from "../../model/connections";

export function useDemo(): string | null {
  const scenario = demoScenario(useHashQuery());
  return useContext(ConnectionsStandIn)?.scope ?? scenario;
}
