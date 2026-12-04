// Pan and zoom maths for the plan graph (TH-03.8). Pure. A view is a translate plus a scale, origin top-left.
export interface GraphView { zoom: number; x: number; y: number }
interface Size { w: number; h: number }

const MARGIN = 16;
const ZOOM_CEILING = 4;

/** Where one axis starts: centred when the content fits, else at half the margin so the rest pans. */
const startOf = (content: number, space: number, zoom: number): number => {
	const used = content * zoom;
	return used <= space ? (space - used) / 2 : MARGIN / 2;
};

/**
 * The view that shows `box` in `viewport`. The whole box fits at a scale up to 1; when that scale is under `minScale` the graph
 * would be unreadable, so it fits the height instead (not below `minScale`) and the width pans.
 */
export function fitFloorView(box: Size, viewport: Size, minScale: number): GraphView {
	if (box.w <= 0 || box.h <= 0 || viewport.w <= 0 || viewport.h <= 0) return { zoom: 1, x: 0, y: 0 };
	const byWidth = (viewport.w - MARGIN) / box.w;
	const byHeight = (viewport.h - MARGIN) / box.h;
	const whole = Math.min(byWidth, byHeight, 1);
	const zoom = whole >= minScale ? whole : Math.max(minScale, Math.min(byHeight, 1));
	return { zoom, x: startOf(box.w, viewport.w, zoom), y: startOf(box.h, viewport.h, zoom) };
}

/** Zoom by `factor` about `focus` (viewport coordinates), kept between `floor` and 4. Reaching the floor refits the box. */
export function zoomedGraphView(view: GraphView, factor: number, floor: number, focus: { x: number; y: number }, box: Size, viewport: Size): GraphView {
	const next = Math.min(ZOOM_CEILING, Math.max(floor, view.zoom * factor));
	if (next === view.zoom) return view;
	if (next === floor) return { zoom: floor, x: (viewport.w - box.w * floor) / 2, y: (viewport.h - box.h * floor) / 2 };
	const ratio = next / view.zoom;
	return { zoom: next, x: focus.x - (focus.x - view.x) * ratio, y: focus.y - (focus.y - view.y) * ratio };
}
