using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace UnionMcpTray
{
    internal static class NativeWin32
    {
        internal const uint MF_STRING = 0x00000000;
        internal const uint MF_GRAYED = 0x00000001;
        internal const uint MF_DISABLED = 0x00000002;
        internal const uint MF_SEPARATOR = 0x00000800;

        internal const uint TPM_LEFTALIGN = 0x0000;
        internal const uint TPM_RIGHTBUTTON = 0x0002;
        internal const uint TPM_BOTTOMALIGN = 0x0020;
        internal const uint TPM_NONOTIFY = 0x0080;
        internal const uint TPM_RETURNCMD = 0x0100;

        internal const uint WM_NULL = 0x0000;
        internal const int WS_EX_TOOLWINDOW = 0x00000080;

        [StructLayout(LayoutKind.Sequential)]
        internal struct POINT
        {
            public int X;
            public int Y;
        }

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern IntPtr CreatePopupMenu();

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern bool AppendMenuW(IntPtr hMenu, uint uFlags, UIntPtr uIDNewItem, string lpNewItem);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetMenuDefaultItem(IntPtr hMenu, uint uItem, uint fByPos);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern uint TrackPopupMenuEx(IntPtr hMenu, uint uFlags, int x, int y, IntPtr hwnd, IntPtr lptpm);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool DestroyMenu(IntPtr hMenu);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        // Windows 10 1903+ / Windows 11 native dark-mode menu support (uxtheme.dll ordinals 135 & 136).
        // PreferredAppMode: 1 = AllowDark (automatically follows Windows system Light/Dark mode).
        [DllImport("uxtheme.dll", EntryPoint = "#135", SetLastError = true)]
        private static extern int SetPreferredAppMode(int preferredAppMode);

        [DllImport("uxtheme.dll", EntryPoint = "#136", SetLastError = true)]
        private static extern void FlushMenuThemes();

        internal static void EnableHighDpi()
        {
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (HANDLE)-4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
            }
            catch { }
            try
            {
                SetProcessDPIAware();
            }
            catch { }
        }

        internal static void EnableNativeSystemMenuTheme()
        {
            try
            {
                SetPreferredAppMode(1);
                FlushMenuThemes();
            }
            catch
            {
                // Older Windows builds fall back cleanly to standard native Win32 menu theme.
            }
        }

        internal static void TryFlushMenuThemes()
        {
            try
            {
                FlushMenuThemes();
            }
            catch { }
        }
    }

    internal sealed class HiddenMenuHostForm : Form
    {
        public HiddenMenuHostForm()
        {
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000);
            Size = new Size(1, 1);
            CreateHandle();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= NativeWin32.WS_EX_TOOLWINDOW;
                return cp;
            }
        }
    }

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
        private const string PowerShellExe = @"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe";
        private readonly TrayOptions _options;
        private readonly NotifyIcon _notifyIcon;
        private readonly System.Windows.Forms.Timer _pollTimer;
        private readonly HiddenMenuHostForm _hostWindow;
        private readonly EventWaitHandle _shutdownEvent;
        private readonly Thread _shutdownWatcher;
        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };

        private TraySnapshot _snapshot = new TraySnapshot();
        private IntPtr _currentIconHandle = IntPtr.Zero;
        private string _lastVisualKey = string.Empty;
        private volatile bool _busyAction = false;
        private volatile bool _disposed = false;
        private bool _menuOpen = false;

        public TrayApplicationContext(TrayOptions options)
        {
            _options = options;

            _hostWindow = new HiddenMenuHostForm();
            if (_hostWindow.Handle == IntPtr.Zero)
            {
                throw new InvalidOperationException("Unable to initialize WinForms message handle.");
            }

            _notifyIcon = new NotifyIcon();
            _notifyIcon.MouseUp += OnTrayMouseUp;

            RefreshSnapshot();
            UpdateIconAndTooltip();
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
                _hostWindow.BeginInvoke((Action)GracefulExit);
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
            try { _shutdownEvent.Dispose(); } catch { }
            try { _hostWindow.Dispose(); } catch { }
            ExitThread();
        }

        private void OnTrayMouseUp(object sender, MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Right || e.Button == MouseButtons.Left)
            {
                ShowNativePopupMenu();
            }
        }

        private void ShowNativePopupMenu()
        {
            if (_disposed || _menuOpen) return;
            _menuOpen = true;
            IntPtr hMenu = IntPtr.Zero;
            Action selectedAction = null;
            try
            {
                RefreshSnapshot();
                UpdateIconAndTooltip();
                NativeWin32.TryFlushMenuThemes();

                hMenu = NativeWin32.CreatePopupMenu();
                if (hMenu == IntPtr.Zero) return;

                var actions = new Dictionary<uint, Action>();
                uint nextId = 100;

                string headerText;
                if (!_snapshot.Online) headerText = "Union MCP · Dashboard 未啟動";
                else if (_snapshot.GlobalFreeze) headerText = "Union MCP · 全域急停凍結中";
                else headerText = string.Format("Union MCP · 在線（{0} Session · {1} 執行中）", _snapshot.ActiveSessions.Count, _snapshot.InFlightTools);

                AppendDisabledItem(hMenu, nextId++, headerText);
                NativeWin32.AppendMenuW(hMenu, NativeWin32.MF_SEPARATOR, UIntPtr.Zero, null);

                if (!_snapshot.Online)
                {
                    AppendDisabledItem(hMenu, nextId++, "點擊下方「開啟 Dashboard」將自動補啟");
                }
                else if (_snapshot.ActiveSessions.Count == 0)
                {
                    AppendDisabledItem(hMenu, nextId++, "目前無運作中 Session");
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
                        uint itemId = nextId++;
                        NativeWin32.AppendMenuW(hMenu, NativeWin32.MF_STRING, new UIntPtr(itemId), EscapeMenuText(label));
                        actions[itemId] = () => OpenDashboardAsync("#sessions");
                    }
                    if (_snapshot.ActiveSessions.Count > limit)
                    {
                        uint moreId = nextId++;
                        string moreLabel = string.Format("尚有 {0} 個 Session（開啟 Dashboard 檢視）", _snapshot.ActiveSessions.Count - limit);
                        NativeWin32.AppendMenuW(hMenu, NativeWin32.MF_STRING, new UIntPtr(moreId), EscapeMenuText(moreLabel));
                        actions[moreId] = () => OpenDashboardAsync("#sessions");
                    }
                }

                NativeWin32.AppendMenuW(hMenu, NativeWin32.MF_SEPARATOR, UIntPtr.Zero, null);

                uint openId = nextId++;
                NativeWin32.AppendMenuW(hMenu, NativeWin32.MF_STRING, new UIntPtr(openId), "開啟 Dashboard");
                NativeWin32.SetMenuDefaultItem(hMenu, openId, 0);
                actions[openId] = () => OpenDashboardAsync(string.Empty);

                uint restartId = nextId++;
                bool canRestart = !_busyAction && !string.IsNullOrEmpty(_options.ConfigPath) && !string.IsNullOrEmpty(_options.ScriptsDir);
                uint restartFlags = canRestart ? NativeWin32.MF_STRING : (NativeWin32.MF_STRING | NativeWin32.MF_DISABLED | NativeWin32.MF_GRAYED);
                NativeWin32.AppendMenuW(hMenu, restartFlags, new UIntPtr(restartId), _busyAction ? "重啟 Dashboard 中..." : "重啟 Dashboard");
                if (canRestart)
                {
                    actions[restartId] = () => RestartDashboardAsync();
                }
                // Intentionally no Exit item: shutdown is handled exclusively through authenticated Web UI.

                NativeWin32.POINT pt;
                if (!NativeWin32.GetCursorPos(out pt))
                {
                    pt.X = Cursor.Position.X;
                    pt.Y = Cursor.Position.Y;
                }

                NativeWin32.SetForegroundWindow(_hostWindow.Handle);
                uint cmd = NativeWin32.TrackPopupMenuEx(
                    hMenu,
                    NativeWin32.TPM_LEFTALIGN | NativeWin32.TPM_BOTTOMALIGN | NativeWin32.TPM_RIGHTBUTTON | NativeWin32.TPM_RETURNCMD | NativeWin32.TPM_NONOTIFY,
                    pt.X,
                    pt.Y,
                    _hostWindow.Handle,
                    IntPtr.Zero
                );
                NativeWin32.PostMessage(_hostWindow.Handle, NativeWin32.WM_NULL, IntPtr.Zero, IntPtr.Zero);

                if (cmd != 0)
                {
                    actions.TryGetValue(cmd, out selectedAction);
                }
            }
            finally
            {
                if (hMenu != IntPtr.Zero)
                {
                    NativeWin32.DestroyMenu(hMenu);
                }
                _menuOpen = false;
            }

            if (selectedAction != null)
            {
                selectedAction();
            }
        }

        private static void AppendDisabledItem(IntPtr hMenu, uint id, string text)
        {
            NativeWin32.AppendMenuW(
                hMenu,
                NativeWin32.MF_STRING | NativeWin32.MF_DISABLED | NativeWin32.MF_GRAYED,
                new UIntPtr(id),
                EscapeMenuText(text)
            );
        }

        private static string EscapeMenuText(string value)
        {
            return string.IsNullOrEmpty(value) ? string.Empty : value.Replace("&", "&&");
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
                NativeWin32.DestroyIcon(_currentIconHandle);
                _currentIconHandle = IntPtr.Zero;
            }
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
                            _hostWindow.BeginInvoke((Action)(() =>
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
                            _hostWindow.BeginInvoke((Action)(() =>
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

                NativeWin32.EnableHighDpi();
                NativeWin32.EnableNativeSystemMenuTheme();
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
