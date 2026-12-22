/// <reference types="vite/client" />

interface Window {
  __INKPOINT_DISABLE_GPU_BEAM_SNAPSHOT__?: boolean;
  __INKPOINT_SETTINGS_BEAM_MODE__?: "gpu-snapshot" | "svg-rgb" | "svg-single";
  __INKPOINT_SKIP_BEAM_DRAW__?: boolean;
}
