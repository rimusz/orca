import { app } from 'electron'

// Builds made with self-update off behave like unpackaged dev builds: no checks, downloads or installs.
const SELF_UPDATE_DISABLED =
  typeof ORCA_SELF_UPDATE_DISABLED !== 'undefined' && ORCA_SELF_UPDATE_DISABLED === true

export function isSelfUpdateDisabled(): boolean {
  return SELF_UPDATE_DISABLED
}

export function canSelfUpdate(): boolean {
  return app.isPackaged && !SELF_UPDATE_DISABLED
}
