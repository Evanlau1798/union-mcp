using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

class UnionLauncher {
    [STAThread]
    static int Main(string[] args) {
        string action;
        if (args.Length == 0) action = "open";
        else if (args.Length != 1) return 2;
        else if (args[0] == "control") action = "control";
        else if (args[0] == "init-auth") action = "init-auth";
        else if (args[0] == "union-mcp://dashboard" || args[0] == "union-mcp://dashboard/") action = "dashboard";
        else if (args[0] == "union-mcp://repair" || args[0] == "union-mcp://repair/") action = "repair";
        else return 2;
        var language = System.Globalization.CultureInfo.CurrentUICulture.Name.ToLowerInvariant();
        try {
            var root = AppDomain.CurrentDomain.BaseDirectory;
            var current = Path.Combine(root, "current.txt");
            var runtime = Path.Combine(root, "runtime");
            if (File.Exists(current)) {
                var version = File.ReadAllText(current).Trim();
                if (!System.Text.RegularExpressions.Regex.IsMatch(version, @"\A[a-f0-9]{40}\z")) throw new InvalidDataException();
                runtime = Path.Combine(root, "versions", version, "runtime");
            }
            var data = Path.Combine(root, "data");
            var first = !File.Exists(Path.Combine(data, "dashboard", "auth.json"));
            var info = new ProcessStartInfo(Path.Combine(runtime,"node.exe"),"scripts/bootstrap.mjs " + action);
            info.WorkingDirectory = runtime;
            info.UseShellExecute = false;
            info.CreateNoWindow = action != "init-auth" && !(first && (action == "open" || action == "control"));
            info.EnvironmentVariables["UNION_INSTALL_ROOT"] = root;
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            using (var worker = Process.Start(info)) {
                worker.WaitForExit();
                if (worker.ExitCode != 0) throw new InvalidOperationException();
            }
            return 0;
        } catch {
            string message = language.StartsWith("ja") ? "Union MCP を開けません。インストール先とアクセス権を確認してください。" :
                language.StartsWith("zh") ? (language.Contains("hant") || language.EndsWith("-tw") || language.EndsWith("-mo") || language.EndsWith("-hk") ? "無法開啟 Union MCP，請檢查安裝目錄與權限。" : "无法打开 Union MCP，请检查安装目录和权限。") :
                "Could not open Union MCP. Check the installation folder and access permissions.";
            MessageBox.Show(message, "Union MCP", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
