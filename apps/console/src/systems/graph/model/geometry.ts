/** A point in the plane: world units for node positions, CSS pixels for screen positions. */
export interface Point {
	x: number;
	y: number;
}

/** A node's stored world position. */
export type Position = Point;

/** A screen-space point (pointer events, overlay positions). */
export type Pt = Point;
