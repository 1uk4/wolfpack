/** WOLF ORBIT (pure): a saved-topic dot circles its own wolf, just outside the wolf's observation buffer arc, and follows it. Nothing here knows where Home is. */
import { orbitPhase, ringSlots, type Pt } from "./live-rings";

/** The wolf a dot orbits: its centre and icon radius (world units). */
export interface OrbitBody extends Pt {
  r: number;
}

/** Gap from the wolf icon to the buffer arc (screen px), and from the arc to the dots. */
const ARC_GAP_PX = 5;
const DOT_GAP_PX = 9;
/** Seconds per revolution. */
const ORBIT_SEC = 24;

/** Where topic dot `slot` is at `wall` ms: on a circle about the wolf, outside its buffer arc. Reduced motion: still, spread by slot. `k` is the view zoom. */
export function wolfOrbitPos(body: OrbitBody, slot: number, wall: number, reduced: boolean, k: number): Pt {
  const radius = body.r + (ARC_GAP_PX + DOT_GAP_PX) / k;
  return ringSlots(body, radius, 1, slot * 2.4 + orbitPhase(wall, ORBIT_SEC, reduced))[0]!;
}
