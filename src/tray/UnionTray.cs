using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace UnionMcpTray
{
    internal sealed partial class TrayApplicationContext : ApplicationContext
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
            try
            {
                _notifyIcon.Visible = false;
                var icon = _notifyIcon.Icon;
                _notifyIcon.Dispose();
                if (icon != null) icon.Dispose();
            }
            catch { }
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

        internal static Bitmap LoadBrandBitmap(int size)
        {
            // Framework Icon.ToBitmap reads PNG-compressed ICO bytes as a raw DIB.
            // Use Windows' decoded HICON while its owning Icon is still alive.
            using (var source = typeof(TrayApplicationContext).Assembly.GetManifestResourceStream("Union.ico"))
            using (var mark = new Icon(source, size, size))
            using (var decoded = Icon.FromHandle(mark.Handle))
                return decoded.ToBitmap();
        }

        private void SetRenderedIcon(string state, int activeCount)
        {
            var status = state == "frozen" ? Color.FromArgb(244, 63, 94)
                : state == "active" ? Color.FromArgb(10, 132, 255)
                : state == "online" ? Color.FromArgb(52, 199, 89)
                : Color.FromArgb(135, 141, 155);
            bool counted = activeCount > 0 && state != "offline";
            var badge = counted ? new RectangleF(14, 14, 17, 17) : new RectangleF(22, 22, 9, 9);
            using (var bmp = LoadBrandBitmap(32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var brush = new SolidBrush(status))
                using (var border = new Pen(Color.FromArgb(22, 24, 34), 1.5f))
                {
                    g.FillEllipse(brush, badge);
                    g.DrawEllipse(border, badge);
                }
                if (counted)
                {
                    string text = activeCount > 9 ? "9+" : activeCount.ToString();
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    using (var font = new Font("Segoe UI", text.Length > 1 ? 8.5f : 10f, FontStyle.Bold, GraphicsUnit.Pixel))
                    using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                        g.DrawString(text, font, Brushes.White, badge, format);
                }

                IntPtr handle = bmp.GetHicon();
                try
                {
                    using (var rendered = Icon.FromHandle(handle))
                    {
                        var previous = _notifyIcon.Icon;
                        _notifyIcon.Icon = (Icon)rendered.Clone();
                        if (previous != null) previous.Dispose();
                    }
                }
                finally { NativeWin32.DestroyIcon(handle); }
            }
        }
    }
}
