import type { QueryKey } from "@tanstack/react-query";
import type { LoopsResponse } from "@wolfpack/protocol";
import type { Api } from "../sdk";
import type { QueryDef } from "./hooks";

export const loopKeys = { list: (): QueryKey => ["loops", "list"] };

export const loopList = (api: Api): QueryDef<LoopsResponse> => ({ queryKey: loopKeys.list(), queryFn: () => api.work.listLoops({}) });
