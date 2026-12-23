import { z } from "zod";

/** Largest coordinate magnitude a stored position may have (the console's SANE_COORD / MAX_COORD). */
export const GRAPH_POSITION_MAX_COORD = 1e5;
/** Most positions in one PUT (the console's MAX_STORED_POSITIONS). */
export const GRAPH_POSITIONS_BATCH_MAX = 20_000;
/** Longest node label the graph keeps. */
export const GRAPH_LABEL_MAX = 120;

const coord = z.number().finite().min(-GRAPH_POSITION_MAX_COORD).max(GRAPH_POSITION_MAX_COORD);
/** Stored graph node positions, by node id. No size cap beyond the request limit (2 MB). */
export const GraphPositionsSchema = z.record(z.string().max(512), z.object({ x: coord, y: coord }));
const GraphPositionsBatchSchema = GraphPositionsSchema.refine(
  (r) => Object.keys(r).length <= GRAPH_POSITIONS_BATCH_MAX,
  `at most ${GRAPH_POSITIONS_BATCH_MAX} positions per request`,
);
export const GraphPositionsResponseSchema = z.object({ positions: GraphPositionsSchema });
/** PUT merges these onto what is stored: ids the body does not mention are kept. */
export const GraphPositionsBodySchema = z.object({ positions: GraphPositionsBatchSchema });
export const GraphPositionsAckSchema = z.object({ stored: z.number().int() });
