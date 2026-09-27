// Phone-sized screens and primary touch devices use the OS text-selection menu.
export const MOBILE_SELECTION_QUERY = '(max-width: 760px), (hover: none) and (pointer: coarse)';
export const usesNativeTouchSelection = () => matchMedia(MOBILE_SELECTION_QUERY).matches;
