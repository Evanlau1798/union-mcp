# Example launcher script for HTTP mode (copy to .artifacts/start-http.ps1 and edit paths).
$ErrorActionPreference = 'Stop'

$env:UNION_MCP_HTTP_CONFIG = 'C:\path\to\union-mcp\.artifacts\union-http.json'

# Optional: configure additional skill directories (JSON array)
# $env:UNION_MCP_SKILL_SOURCES = '[{"source":"user-skills","root":"C:/Users/YOUR_USERNAME/.agents/skills","scope":"global"}]'

# Optional: enable providers as needed (omit unused ones; paired settings must both be set)
# $env:UNION_ANTIGRAVITY_ROOT = 'C:\Users\YOUR_USERNAME\.gemini'
# $env:UNION_CODEX_CALLER_THREAD_ID = '00000000-0000-0000-0000-000000000000'
# $env:UNION_CODEX_DAEMON_HOME = 'C:\Users\YOUR_USERNAME\.codex'
# $env:UNION_CODEX_DAEMON_EXECUTABLE = 'C:\path\to\codex.exe'
# $env:UNION_EGO_BROWSER_EXECUTABLE = 'C:\path\to\ego-browser.exe'
# $env:UNION_AGENT_DESKTOP_EXECUTABLE = 'C:\path\to\agent-desktop.exe'
# $env:UNION_AGENT_DESKTOP_SHA256 = '0000000000000000000000000000000000000000000000000000000000000000'
# $env:UNION_CUA_DRIVER_EXECUTABLE = 'C:\path\to\cua-driver.exe'
# $env:UNION_CUA_DRIVER_SHA256 = '0000000000000000000000000000000000000000000000000000000000000000'

& 'C:\Program Files\nodejs\node.exe' 'C:\path\to\union-mcp\dist\server.js'
