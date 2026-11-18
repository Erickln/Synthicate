// Debug hooks the browser tests use to drive the players (window.__synHost / __synGuest).
// On in development and in the e2e build (VITE_E2E_HOOKS=1, scripts/e2e.sh); never in the app
// party.sh or the Windows app ships.
export const TEST_HOOKS: boolean = import.meta.env.DEV || import.meta.env.VITE_E2E_HOOKS === '1'
