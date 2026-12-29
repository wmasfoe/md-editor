import {
  createRuntimeFileService,
  type NativeSaveRuntimeRegistration,
  type RuntimeFileService,
} from "@md-editor/file-system";
import { createDesktopFileAdapter, createDesktopNativeSaveAdapter } from "./file-adapter";

export function createDesktopRuntimeFileService(
  registration: NativeSaveRuntimeRegistration,
): RuntimeFileService {
  // A native dialog can remain open indefinitely. Only its real result can release save admission.
  return createRuntimeFileService(
    createDesktopFileAdapter(),
    createDesktopNativeSaveAdapter(),
    registration,
  );
}
