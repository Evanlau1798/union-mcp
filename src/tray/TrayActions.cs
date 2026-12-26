using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Globalization;
using System.Web.Script.Serialization;

namespace UnionMcpTray
{
    internal sealed partial class TrayApplicationContext
    {
        internal static string DashboardTarget(string configured)
        {
            if (!IsSafeLoopbackUrl(configured)) return null;
            return new Uri(configured).GetLeftPart(UriPartial.Authority) + "/";
        }

        private void OpenDashboard() { OpenDashboard(_options.DashboardUrl); }

        internal static void OpenDashboard(string configured)
        {
            var target = DashboardTarget(configured);
            if (target == null) return;
            try { Process.Start(new ProcessStartInfo { FileName = target, UseShellExecute = true }); }
            catch { }
        }

        internal static string Language(string statusFile)
        {
            try
            {
                if (!Path.IsPathRooted(statusFile)) throw new InvalidDataException();
                var dir = Path.GetDirectoryName(statusFile);
                var serializer = new JavaScriptSerializer { MaxJsonLength = 16384 };
                var config = Path.Combine(dir, "config.json");
                if (File.Exists(config))
                {
                    var auth = ReadString(serializer.Deserialize<Dictionary<string, object>>(File.ReadAllText(config)), "auth_path");
                    if (Path.IsPathRooted(auth)) dir = Path.GetDirectoryName(auth);
                }
                var json = File.ReadAllText(Path.Combine(dir, "language.json"));
                var preference = ReadString(serializer.Deserialize<Dictionary<string, object>>(json), "language");
                if (preference == "en" || preference == "ja" || preference == "zh-TW" || preference == "zh-CN") return preference;
            }
            catch { }
            var culture = CultureInfo.CurrentUICulture.Name.ToLowerInvariant();
            if (culture.StartsWith("ja")) return "ja";
            if (!culture.StartsWith("zh")) return "en";
            return culture.Contains("hant") || culture.EndsWith("-tw") || culture.EndsWith("-mo") || culture.EndsWith("-hk") ? "zh-TW" : "zh-CN";
        }

        internal static string TextFor(string language, string en, string tw, string cn, string ja)
        {
            return language == "ja" ? ja : language == "zh-TW" ? tw : language == "zh-CN" ? cn : en;
        }

        private string _language;
        private string T(string en, string tw, string cn, string ja) { return TextFor(_language,en,tw,cn,ja); }

        internal static bool IsSafeLoopbackUrl(string url)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri)) return false;
            if (uri.Scheme != Uri.UriSchemeHttp || uri.UserInfo.Length != 0 || uri.Port < 1) return false;
            return string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase);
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
