// Keep the public barrel, but let presentation depend on primitives directly.
// A previously cached root must not hide a newly added presentation API.
export {
  statusPreset, frameRail, frameRows, paintFramePerimeter, FRAME_SWEEP_SPEED, fitLabel,
  frameGlyphs, FRAME_GLYPHS, toolRows, RAIL, placeWidth, railRows, framePlacement, FRAME_PLACEMENTS,
  viewportMode, isPhoneWidth, placeFrame, hintBar, scrollWindow, frameDivider, sectionHeader, inheritSurface,
} from "./primitives.js";
export { FRAME_POSITIONS, FRAME_STATES, framePresentationDefaults, readFramePresentation, validateFramePresentation, createFrameController, presentationRows } from "./presentation.js";
