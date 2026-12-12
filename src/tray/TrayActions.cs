using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace UnionMcpTray
{
    internal sealed partial class TrayApplicationContext
    {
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
}
