using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

class UnionLauncher {
    [STAThread]
    static int Main(string[] args) {
        if (args.Length != 0 && !(args.Length == 1 && (args[0] == "union-mcp://dashboard" || args[0] == "union-mcp://dashboard/"))) return 2;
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
            var info = new ProcessStartInfo(Path.Combine(runtime,"node.exe"),"scripts/bootstrap.mjs");
            info.WorkingDirectory = runtime;
            info.UseShellExecute = false;
            info.CreateNoWindow = !first;
            info.EnvironmentVariables["UNION_INSTALL_ROOT"] = root;
            info.EnvironmentVariables.Remove("NODE_OPTIONS");
            info.EnvironmentVariables.Remove("NODE_PATH");
            using (var worker = Process.Start(info)) {
                worker.WaitForExit();
                if (worker.ExitCode != 0) throw new InvalidOperationException();
            }
            return 0;
        } catch {
            MessageBox.Show("Could not open Union MCP. Check that the ZIP is fully extracted in a writable directory and port 28330 is available.", "Union MCP", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
