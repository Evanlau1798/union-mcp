// An existing preview database or launcher must not opt a stable installation into Work.
export const workEnabled = () => process.env.UNION_MCP_ENABLE_WORK === '1';
