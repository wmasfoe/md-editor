/**
 * @file index.ts
 * @description AI 引擎开启光束组件的公共导出口（供 Desktop / Web / uTools 复用）。
 */

export {
  AiActivationBeamOverlay,
  type AiActivationBeamOverlayProps,
  type AiActivationBeamRefractionMode,
  type AiActivationBeamTheme,
  type AiActivationBeamTrigger,
} from "./AiActivationBeamOverlay";
export { releaseBeamBackdrop, storeBeamBackdrop, takeBeamBackdrop } from "./backdrop-store";
export {
  BEAM_BASE_DELAY_MS,
  BEAM_EVENT_TTL_MS,
  BEAM_MAX_DELAY_MS,
  BEAM_MAX_OFF_RECT_DISTANCE_PX,
  BEAM_MIN_DELAY_MS,
  BEAM_WAVE_SPEED_PX_PER_SEC,
  clampOffRectOrigin,
  computeCrossWindowDelayMs,
  createBeamEventDeduper,
  isValidBeamBackdrop,
  projectCrossWindowOrigin,
  type AiActivationBeamBackdrop,
  type AiActivationBeamEventPayload,
  type AiActivationBeamIntensity,
  type BeamEventDeduper,
  type ClampedBeamOrigin,
  type CrossWindowDelayOptions,
  type CrossWindowOriginInput,
  type CrossWindowOriginPoint,
} from "./beam-geometry";
export {
  GLASS_RING_DISPLACEMENT_SIZE,
  GLASS_RING_EDGE_FADE_END,
  GLASS_RING_EDGE_FADE_START,
  GLASS_RING_EDGE_GUARD_PX,
  GLASS_RING_PEAK_NORM,
  getEdgeGuardMaskDataUrl,
  getGlassRingDisplacementDataUrl,
  isBeamRefractionAssetsReady,
  prewarmBeamRefractionAssets,
} from "./displacement-map";
export {
  createBeamPerfTracker,
  type AiBeamRefractionBackend,
  type BeamFirstFrameInfo,
  type BeamPerfReport,
  type BeamPerfTracker,
} from "./beam-perf";
export {
  GLASS_BEAM_BACKDROP_UPLOAD_CHUNK_BYTES,
  GLASS_BEAM_CANCEL_FADE_MS,
  GLASS_BEAM_FRAGMENT_SHADER,
  GLASS_BEAM_FULL_DURATION_MS,
  GLASS_BEAM_FULL_WAVE_DURATION_SEC,
  GLASS_BEAM_REDUCED_FADE_IN_MS,
  GLASS_BEAM_REDUCED_FADE_OUT_MS,
  GLASS_BEAM_REDUCED_HOLD_MS,
  GLASS_BEAM_REDUCED_MOTION_TOTAL_MS,
  GLASS_BEAM_SUBTLE_DURATION_MS,
  GLASS_BEAM_SUBTLE_WAVE_DURATION_SEC,
  GLASS_BEAM_TAIL_BORDER_DEPTH_FACTOR,
  GLASS_BEAM_TAIL_BORDER_MAX_BLOOM_DEPTH,
  GLASS_BEAM_TAIL_BORDER_MAX_PX,
  GLASS_BEAM_VERTEX_SHADER,
  createGlassBeamRenderer,
  getGlassBeamRenderer,
  invalidateGlassBeamRenderer,
  startGlassBeamRenderer,
  type GlassBeamRenderState,
  type GlassBeamRenderer,
  type GlassBeamRendererInitStatus,
  type GlassBeamRendererStart,
} from "./glass-shader";
