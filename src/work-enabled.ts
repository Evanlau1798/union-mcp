// The local dashboard can start a workspace without opting unrelated MCP processes in.
export const dashboardWorkEnabled = () =>
  process.env.UNION_MCP_ENABLE_WORK === undefined || process.env.UNION_MCP_ENABLE_WORK === '1';

// Standalone servers need an explicit opt-in. An old profile containing only a
// database path must never publish new tools or start an event listener.
export const workEnabled = () => process.env.UNION_MCP_ENABLE_WORK === '1' ||
  (dashboardWorkEnabled() && process.env.UNION_MCP_WORK_MANAGED === '1' &&
    !!process.env.UNION_MCP_WORK_DB && !!process.env.UNION_MCP_WORK_ORIGIN);
