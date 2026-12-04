/**
 * Class string for an icon-only button up to 24px square: a transparent pseudo-element grows the tap area to 44px on a phone
 * without changing the visual size. Gone from md up. Put it on the button; the button needs no overflow-hidden.
 */
export const hitArea = "relative before:absolute before:-inset-2.5 before:content-[''] md:before:hidden";
