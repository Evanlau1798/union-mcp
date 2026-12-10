using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace UnionMcpTray
{
    internal sealed class SessionItem
    {
        public string ContextId;
        public string ChannelName;
        public string Task;
        public int DocsComplete;
        public int DocsRequired;
        public int RunningJobs;
    }

    internal sealed class TraySnapshot
    {
        public bool Online;
        public bool GlobalFreeze;
        public long UpdatedAt;
        public int DashboardPid;
        public int OnlineChannels;
        public int InFlightTools;
        public int RunningJobs;
        public List<SessionItem> ActiveSessions = new List<SessionItem>();
    }

    internal sealed class TrayOptions
    {
        public string StatusFile = string.Empty;
        public string ConfigPath = string.Empty;
        public string DashboardUrl = "http://127.0.0.1:28330";
        public string ScriptsDir = string.Empty;
        public string ServiceName = "union-dashboard";
        public string ShutdownEventName = string.Empty;
        public string MutexName = string.Empty;
        public bool NoBrowserOnDuplicate = false;
    }

    internal sealed class TrayApplicationContext : ApplicationContext
    {
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        private const string PowerShellExe = @"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        private readonly TrayOptions _options;
        private readonly NotifyIcon _notifyIcon;
        private readonly ContextMenuStrip _menu;
        private readonly System.Windows.Forms.Timer _pollTimer;
        private readonly Control _invoker;
        private readonly EventWaitHandle _shutdownEvent;
        private readonly Thread _shutdownWatcher;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };

        private TraySnapshot _snapshot = new TraySnapshot();
        private IntPtr _currentIconHandle = IntPtr.Zero;
        private string _lastVisualKey = string.Empty;
        private volatile bool _busyAction = false;
        private volatile bool _disposed = false;

        public TrayApplicationContext(TrayOptions options)
        {
            _options = options;

            _invoker = new Control();
            var unusedHandle = _invoker.Handle;
            if (unusedHandle == IntPtr.Zero)
            {
                throw new InvalidOperationException("Unable to initialize WinForms message handle.");
            }

            _menu = new ContextMenuStrip();
            _menu.ShowImageMargin = false;
            _menu.Opening += (sender, args) => RebuildMenu();

            _notifyIcon = new NotifyIcon();
            _notifyIcon.ContextMenuStrip = _menu;
            _notifyIcon.MouseClick += OnTrayMouseClick;
            _notifyIcon.MouseDoubleClick += OnTrayMouseDoubleClick;

            RefreshSnapshot();
            UpdateIconAndTooltip();
            RebuildMenu();
            _notifyIcon.Visible = true;

            _pollTimer = new System.Windows.Forms.Timer();
            _pollTimer.Interval = 1500;
            _pollTimer.Tick += (sender, args) =>
            {
                RefreshSnapshot();
                UpdateIconAndTooltip();
            };
            _pollTimer.Start();

            _shutdownEvent = new EventWaitHandle(false, EventResetMode.ManualReset, _options.ShutdownEventName);
            _shutdownWatcher = new Thread(WatchShutdownSignal);
            _shutdownWatcher.IsBackground = true;
            _shutdownWatcher.Start();
        }

        private void WatchShutdownSignal()
        {
            try
            {
                _shutdownEvent.WaitOne();
            }
            catch
            {
                return;
            }
            if (_disposed) return;
            try
            {
                _invoker.BeginInvoke((Action)GracefulExit);
            }
            catch
            {
                // Window handle already disposed.
            }
        }

        private void GracefulExit()
        {
            if (_disposed) return;
            _disposed = true;
            try { _pollTimer.Stop(); _pollTimer.Dispose(); } catch { }
            try { _notifyIcon.Visible = false; _notifyIcon.Dispose(); } catch { }
            ReleaseCurrentIcon();
            try { _menu.Dispose(); } catch { }
            try { _shutdownEvent.Dispose(); } catch { }
            try { _invoker.Dispose(); } catch { }
            ExitThread();
        }

        private void OnTrayMouseClick(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                RefreshSnapshot();
                RebuildMenu();
                try
                {
                    var showMethod = typeof(NotifyIcon).GetMethod(
                        "ShowContextMenu",
                        BindingFlags.Instance | BindingFlags.NonPublic
                    );
                    if (showMethod != null)
                    {
                        showMethod.Invoke(_notifyIcon, null);
                    }
                }
                catch
                {
                    // Fallback to cursor position if internal method is unavailable.
                    _menu.Show(Cursor.Position);
                }
            }
        }

        private void OnTrayMouseDoubleClick(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left)
            {
                OpenDashboardAsync(string.Empty);
            }
        }

        private void RefreshSnapshot()
        {
            var next = new TraySnapshot();
            try
            {
                if (!string.IsNullOrEmpty(_options.StatusFile) && File.Exists(_options.StatusFile))
                {
                    string raw = File.ReadAllText(_options.StatusFile, Encoding.UTF8);
                    var dict = _json.DeserializeObject(raw) as Dictionary<string, object>;
                    if (dict != null)
                    {
                        next.UpdatedAt = ReadLong(dict, "updated_at");
                        next.DashboardPid = (int)ReadLong(dict, "dashboard_pid");
                        next.GlobalFreeze = ReadBool(dict, "global_freeze");
                        next.OnlineChannels = (int)ReadLong(dict, "online_channels");
                        next.InFlightTools = (int)ReadLong(dict, "in_flight_tools");
                        next.RunningJobs = (int)ReadLong(dict, "running_jobs");

                        var sessionsObj = dict.ContainsKey("active_sessions") ? dict["active_sessions"] as object[] : null;
                        if (sessionsObj != null)
                        {
                            foreach (var entry in sessionsObj)
                            {
                                var row = entry as Dictionary<string, object>;
                                if (row == null) continue;
                                next.ActiveSessions.Add(new SessionItem
                                {
                                    ContextId = ReadString(row, "context_id"),
                                    ChannelName = ReadString(row, "channel_name"),
                                    Task = ReadString(row, "task"),
                                    DocsComplete = (int)ReadLong(row, "docs_complete"),
                                    DocsRequired = (int)ReadLong(row, "docs_required"),
                                    RunningJobs = (int)ReadLong(row, "running_jobs"),
                                });
                            }
                        }

                        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        bool fresh = (nowMs - next.UpdatedAt) <= 15000;
                        bool pidAlive = IsPidAlive(next.DashboardPid);
                        next.Online = fresh && pidAlive;
                    }
                }
            }
            catch
            {
                next.Online = false;
            }

            if (!next.Online)
            {
                next.Online = IsDashboardPortOpen();
            }

            _snapshot = next;
        }

        private bool IsPidAlive(int pid)
        {
            if (pid <= 0) return false;
            try
            {
                using (var proc = Process.GetProcessById(pid))
                {
                    return !proc.HasExited;
                }
            }
            catch
            {
                return false;
            }
        }

        private bool IsDashboardPortOpen()
        {
            try
            {
                var uri = new Uri(_options.DashboardUrl);
                using (var client = new TcpClient())
                {
                    var ar = client.BeginConnect(uri.Host, uri.Port, null, null);
                    bool connected = ar.AsyncWaitHandle.WaitOne(200);
                    if (!connected) return false;
                    client.EndConnect(ar);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private void UpdateIconAndTooltip()
        {
            string state;
            int count = _snapshot.ActiveSessions.Count;
            if (!_snapshot.Online) state = "offline";
            else if (_snapshot.GlobalFreeze) state = "frozen";
            else if (count > 0 || _snapshot.InFlightTools > 0 || _snapshot.RunningJobs > 0) state = "active";
            else state = "online";

            string visualKey = state + ":" + Math.Min(count, 10).ToString();
            if (visualKey != _lastVisualKey)
            {
                _lastVisualKey = visualKey;
                SetRenderedIcon(state, count);
            }

            string tip;
            if (!_snapshot.Online)
            {
                tip = "Union MCP - Dashboard 未啟動";
            }
            else if (_snapshot.GlobalFreeze)
            {
                tip = "Union MCP - 全域急停中";
            }
            else if (count > 0 || _snapshot.InFlightTools > 0)
            {
                tip = string.Format("Union MCP - {0} Session / {1} 執行中", count, _snapshot.InFlightTools);
            }
            else
            {
                tip = string.Format("Union MCP - 在線 ({0} 通道)", _snapshot.OnlineChannels);
            }
            if (tip.Length > 63) tip = tip.Substring(0, 63);
            if (_notifyIcon.Text != tip) _notifyIcon.Text = tip;
        }

        private void SetRenderedIcon(string state, int activeCount)
        {
            const int size = 32;
            Color bgColor = Color.FromArgb(255, 11, 18, 32);
            Color ringColor;
            if (state == "frozen")
            {
                bgColor = Color.FromArgb(255, 34, 12, 20);
                ringColor = Color.FromArgb(255, 244, 63, 94);
            }
            else if (state == "active")
            {
                ringColor = Color.FromArgb(255, 10, 132, 255);
            }
            else if (state == "online")
            {
                ringColor = Color.FromArgb(255, 52, 199, 89);
            }
            else
            {
                ringColor = Color.FromArgb(255, 120, 125, 138);
            }

            using (var bmp = new Bitmap(size, size))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.Clear(Color.Transparent);

                using (var bgBrush = new SolidBrush(bgColor))
                {
                    g.FillEllipse(bgBrush, 1, 1, size - 2, size - 2);
                }
                using (var pen = new Pen(ringColor, 3.2f))
                {
                    g.DrawEllipse(pen, 2.6f, 2.6f, size - 5.2f, size - 5.2f);
                }

                using (var font = new Font("Segoe UI", 12f, FontStyle.Bold, GraphicsUnit.Pixel))
                using (var fgBrush = new SolidBrush(Color.White))
                {
                    var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                    g.DrawString("U", font, fgBrush, new RectangleF(0, 0.5f, size, size), fmt);
                }

                if (activeCount > 0 && state != "offline")
                {
                    string badgeText = activeCount > 9 ? "9+" : activeCount.ToString();
                    var badgeRect = new RectangleF(14, 14, 17, 17);
                    using (var badgeBrush = new SolidBrush(state == "frozen" ? Color.FromArgb(255, 225, 29, 72) : Color.FromArgb(255, 10, 132, 255)))
                    using (var borderPen = new Pen(bgColor, 1.5f))
                    {
                        g.FillEllipse(badgeBrush, badgeRect);
                        g.DrawEllipse(borderPen, badgeRect);
                    }
                    using (var badgeFont = new Font("Segoe UI", badgeText.Length > 1 ? 8.5f : 10f, FontStyle.Bold, GraphicsUnit.Pixel))
                    using (var whiteBrush = new SolidBrush(Color.White))
                    {
                        var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                        g.DrawString(badgeText, badgeFont, whiteBrush, badgeRect, fmt);
                    }
                }

                IntPtr newHandle = bmp.GetHicon();
                Icon nextIcon = Icon.FromHandle(newHandle);
                _notifyIcon.Icon = (Icon)nextIcon.Clone();
                nextIcon.Dispose();
                ReleaseCurrentIcon();
                _currentIconHandle = newHandle;
            }
        }

        private void ReleaseCurrentIcon()
        {
            if (_currentIconHandle != IntPtr.Zero)
            {
                DestroyIcon(_currentIconHandle);
                _currentIconHandle = IntPtr.Zero;
            }
        }

        private void RebuildMenu()
        {
            _menu.Items.Clear();

            string headerText;
            if (!_snapshot.Online) headerText = "Union MCP · Dashboard 未啟動";
            else if (_snapshot.GlobalFreeze) headerText = "Union MCP · 全域急停凍結中";
            else headerText = string.Format("Union MCP · 在線（{0} Session · {1} 執行中）", _snapshot.ActiveSessions.Count, _snapshot.InFlightTools);

            var header = new ToolStripMenuItem(headerText) { Enabled = false };
            _menu.Items.Add(header);
            _menu.Items.Add(new ToolStripSeparator());

            if (!_snapshot.Online)
            {
                _menu.Items.Add(new ToolStripMenuItem("點擊下方「開啟 Dashboard」將自動補啟") { Enabled = false });
            }
            else if (_snapshot.ActiveSessions.Count == 0)
            {
                _menu.Items.Add(new ToolStripMenuItem("目前無運作中 Session") { Enabled = false });
            }
            else
            {
                int limit = Math.Min(_snapshot.ActiveSessions.Count, 10);
                for (int i = 0; i < limit; i++)
                {
                    var s = _snapshot.ActiveSessions[i];
                    string channel = string.IsNullOrEmpty(s.ChannelName) ? "MCP" : s.ChannelName;
                    string task = Clip(string.IsNullOrEmpty(s.Task) ? s.ContextId : s.Task, 34);
                    string suffix = s.RunningJobs > 0 ? string.Format(" · {0} Job", s.RunningJobs) : string.Empty;
                    string label = string.Format("[{0}] {1}{2}", channel, task, suffix);
                    var item = new ToolStripMenuItem(label);
                    item.Click += (sender, args) => OpenDashboardAsync("#sessions");
                    _menu.Items.Add(item);
                }
                if (_snapshot.ActiveSessions.Count > limit)
                {
                    var more = new ToolStripMenuItem(string.Format("尚有 {0} 個 Session（開啟 Dashboard 檢視）", _snapshot.ActiveSessions.Count - limit));
                    more.Click += (sender, args) => OpenDashboardAsync("#sessions");
                    _menu.Items.Add(more);
                }
            }

            _menu.Items.Add(new ToolStripSeparator());

            var openItem = new ToolStripMenuItem("開啟 Dashboard");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += (sender, args) => OpenDashboardAsync(string.Empty);
            _menu.Items.Add(openItem);

            var restartItem = new ToolStripMenuItem(_busyAction ? "重啟 Dashboard 中..." : "重啟 Dashboard");
            restartItem.Enabled = !_busyAction && !string.IsNullOrEmpty(_options.ConfigPath) && !string.IsNullOrEmpty(_options.ScriptsDir);
            restartItem.Click += (sender, args) => RestartDashboardAsync();
            _menu.Items.Add(restartItem);
            // Intentionally no Exit item: shutdown is handled exclusively through authenticated Web UI.
        }

        private void OpenDashboardAsync(string hash)
        {
            string targetUrl = string.IsNullOrEmpty(hash)
                ? _options.DashboardUrl
                : _options.DashboardUrl.TrimEnd('/') + "/" + hash;

            if (IsDashboardPortOpen())
            {
                LaunchBrowser(targetUrl);
                return;
            }

            if (_busyAction || string.IsNullOrEmpty(_options.ConfigPath) || string.IsNullOrEmpty(_options.ScriptsDir))
            {
                LaunchBrowser(targetUrl);
                return;
            }

            _busyAction = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    string starter = Path.Combine(_options.ScriptsDir, "start-services.ps1");
                    if (File.Exists(starter) && File.Exists(_options.ConfigPath))
                    {
                        RunPowerShellHidden(starter, string.Format(
                            "-ConfigPath {0} -ServiceName {1}",
                            QuoteArg(_options.ConfigPath),
                            QuoteArg(_options.ServiceName)
                        ));
                    }
                    LaunchBrowser(targetUrl);
                }
                catch
                {
                    LaunchBrowser(targetUrl);
                }
                finally
                {
                    _busyAction = false;
                    if (!_disposed)
                    {
                        try
                        {
                            _invoker.BeginInvoke((Action)(() =>
                            {
                                RefreshSnapshot();
                                UpdateIconAndTooltip();
                            }));
                        }
                        catch { }
                    }
                }
            });
        }

        private void RestartDashboardAsync()
        {
            if (_busyAction) return;
            _busyAction = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    string manager = Path.Combine(_options.ScriptsDir, "manage-service.ps1");
                    string starter = Path.Combine(_options.ScriptsDir, "start-services.ps1");
                    if (File.Exists(manager) && File.Exists(_options.ConfigPath))
                    {
                        RunPowerShellHidden(manager, string.Format(
                            "-Mode Stop -ConfigPath {0} -ServiceName {1} -CallerPid {2}",
                            QuoteArg(_options.ConfigPath),
                            QuoteArg(_options.ServiceName),
                            Process.GetCurrentProcess().Id
                        ));
                    }
                    if (File.Exists(starter) && File.Exists(_options.ConfigPath))
                    {
                        RunPowerShellHidden(starter, string.Format(
                            "-ConfigPath {0} -ServiceName {1}",
                            QuoteArg(_options.ConfigPath),
                            QuoteArg(_options.ServiceName)
                        ));
                    }
                }
                catch
                {
                    // Keep tray alive so user can retry.
                }
                finally
                {
                    _busyAction = false;
                    if (!_disposed)
                    {
                        try
                        {
                            _invoker.BeginInvoke((Action)(() =>
                            {
                                RefreshSnapshot();
                                UpdateIconAndTooltip();
                            }));
                        }
                        catch { }
                    }
                }
            });
        }

        private static void RunPowerShellHidden(string scriptPath, string extraArgs)
        {
            var psi = new ProcessStartInfo
            {
                FileName = PowerShellExe,
                Arguments = string.Format("-NoProfile -NonInteractive -WindowStyle Hidden -File {0} {1}", QuoteArg(scriptPath), extraArgs),
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            using (var proc = Process.Start(psi))
            {
                if (proc != null)
                {
                    proc.WaitForExit(35000);
                }
            }
        }

        internal static void LaunchBrowser(string url)
        {
            if (!IsSafeLoopbackUrl(url)) return;
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
            catch { }
        }

        internal static bool IsSafeLoopbackUrl(string url)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return false;
            if (uri.Scheme != Uri.UriSchemeHttp) return false;
            return string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase);
        }

        private static string QuoteArg(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private static string Clip(string value, int maxChars)
        {
            if (string.IsNullOrEmpty(value)) return string.Empty;
            string clean = value.Replace("\r", " ").Replace("\n", " ").Trim();
            return clean.Length <= maxChars ? clean : clean.Substring(0, maxChars - 3) + "...";
        }

        private static string ReadString(Dictionary<string, object> dict, string key)
        {
            object val;
            return dict.TryGetValue(key, out val) && val != null ? Convert.ToString(val) : string.Empty;
        }

        private static long ReadLong(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return 0;
            try { return Convert.ToInt64(val); } catch { return 0; }
        }

        private static bool ReadBool(Dictionary<string, object> dict, string key)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return false;
            try { return Convert.ToBoolean(val); } catch { return false; }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            TrayOptions options = ParseArgs(args);
            if (!TrayApplicationContext.IsSafeLoopbackUrl(options.DashboardUrl))
            {
                return 2;
            }

            string sid = WindowsIdentity.GetCurrent().User.Value;
            if (string.IsNullOrEmpty(options.MutexName))
            {
                options.MutexName = "Local\\UnionMcp.Tray." + sid;
            }
            if (string.IsNullOrEmpty(options.ShutdownEventName))
            {
                options.ShutdownEventName = "Local\\UnionMcp.Tray.Shutdown." + sid;
            }

            bool createdNew;
            using (var mutex = new Mutex(true, options.MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    if (!options.NoBrowserOnDuplicate)
                    {
                        TrayApplicationContext.LaunchBrowser(options.DashboardUrl);
                    }
                    return 0;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var ctx = new TrayApplicationContext(options))
                {
                    Application.Run(ctx);
                }
            }
            return 0;
        }

        private static TrayOptions ParseArgs(string[] args)
        {
            var opts = new TrayOptions();
            for (int i = 0; i < args.Length; i++)
            {
                string key = args[i];
                string next = (i + 1 < args.Length) ? args[i + 1] : string.Empty;
                switch (key)
                {
                    case "--status-file": opts.StatusFile = next; i++; break;
                    case "--config-path": opts.ConfigPath = next; i++; break;
                    case "--dashboard-url": opts.DashboardUrl = next; i++; break;
                    case "--scripts-dir": opts.ScriptsDir = next; i++; break;
                    case "--service-name": opts.ServiceName = next; i++; break;
                    case "--shutdown-event": opts.ShutdownEventName = next; i++; break;
                    case "--mutex-name": opts.MutexName = next; i++; break;
                    case "--no-browser-on-duplicate": opts.NoBrowserOnDuplicate = true; break;
                }
            }
            return opts;
        }
    }
}
