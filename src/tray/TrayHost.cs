using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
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
