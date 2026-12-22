// DashData.cs: the data model behind the native dashboard. DashState.Parse
// reads the agent's GET /api/dashboard JSON (see runtime/agent/src/dashjson.js);
// DashText formats it into the Indonesian strings the old HTML dashboard showed;
// DashLayout holds the responsive breakpoint. No UI code here, so it is
// testable from DashDataTest.cs.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace PCRemote
{
    // One class for both an online phone and a recent device record; each
    // list fills the fields it has.
    internal sealed class DashPhone
    {
        public string Id = "", Name = "", Model = "", Os = "", App = "", Link = "", Ip = "";
        public string LastLink = "";
        public long Since, LastSeen;
        public bool Blocked;
    }

    internal sealed class DashLog
    {
        public long Ts;
        public string Kind = "", Text = "";
    }

    internal sealed class DashAuto
    {
        public bool Available, On;
        public string Reason = "", Note = "";
    }

    internal sealed class DashUpdate
    {
        public string Tag = "", Url = "";
        public long Size;
    }

    internal sealed class DashUpdateResult
    {
        public bool Ok;
        public string Tag = "";
        public long At;
    }

    internal sealed class DashQr
    {
        public int Size;
        public string Modules = "";

        public bool Dark(int row, int col)
        {
            if (row < 0 || col < 0 || row >= Size || col >= Size) return false;
            return Modules[row * Size + col] == '1';
        }
    }

    internal sealed class DashState
    {
        public string Name = "", Code = "", CodeRaw = "", Ip = "", Version = "", CheckText = "";
        public string CreditText = "", CreditUrl = "";
        public bool Lan, Internet, Tunnel, RestartSupported;
        public int Monitors;
        public long Now;
        public List<DashPhone> Phones = new List<DashPhone>();
        public List<DashPhone> Recent = new List<DashPhone>();
        public List<DashLog> Log = new List<DashLog>();
        public DashAuto Autostart = new DashAuto();
        public DashUpdate Update;
        public DashUpdateResult UpdateResult;
        public DashQr Qr;

        // Returns null for null/empty/non-JSON/non-object input.
        public static DashState Parse(string json)
        {
            if (string.IsNullOrEmpty(json)) return null;
            try
            {
                JavaScriptSerializer ser = new JavaScriptSerializer();
                ser.MaxJsonLength = int.MaxValue;
                Dictionary<string, object> root = ser.DeserializeObject(json) as Dictionary<string, object>;
                if (root == null) return null;

                DashState s = new DashState();
                s.Name = Str(root, "name");
                s.Code = Str(root, "code");
                s.CodeRaw = Str(root, "codeRaw");
                s.Ip = Str(root, "ip");
                s.Version = Str(root, "version");
                s.CheckText = Str(root, "checkText");
                s.Lan = Bool(root, "lan");
                s.Internet = Bool(root, "internet");
                s.Tunnel = Bool(root, "tunnel");
                s.RestartSupported = Bool(root, "restartSupported");
                s.Monitors = (int)Num(root, "monitors");
                s.Now = Num(root, "now");

                foreach (Dictionary<string, object> o in Objs(root, "phones"))
                {
                    DashPhone p = new DashPhone();
                    ReadPhone(o, p);
                    s.Phones.Add(p);
                }
                foreach (Dictionary<string, object> o in Objs(root, "recent"))
                {
                    DashPhone p = new DashPhone();
                    ReadPhone(o, p);
                    s.Recent.Add(p);
                }
                foreach (Dictionary<string, object> o in Objs(root, "log"))
                {
                    DashLog l = new DashLog();
                    l.Ts = Num(o, "ts");
                    l.Kind = Str(o, "kind");
                    l.Text = Str(o, "text");
                    s.Log.Add(l);
                }

                Dictionary<string, object> a = Obj(root, "autostart");
                if (a != null)
                {
                    s.Autostart.Available = Bool(a, "available");
                    s.Autostart.On = Bool(a, "on");
                    s.Autostart.Reason = Str(a, "reason");
                    s.Autostart.Note = Str(a, "note");
                }

                Dictionary<string, object> u = Obj(root, "update");
                if (u != null)
                {
                    s.Update = new DashUpdate();
                    s.Update.Tag = Str(u, "tag");
                    s.Update.Url = Str(u, "url");
                    s.Update.Size = Num(u, "size");
                }

                Dictionary<string, object> ur = Obj(root, "updateResult");
                if (ur != null)
                {
                    s.UpdateResult = new DashUpdateResult();
                    s.UpdateResult.Ok = Bool(ur, "ok");
                    s.UpdateResult.Tag = Str(ur, "tag");
                    s.UpdateResult.At = Num(ur, "at");
                }

                Dictionary<string, object> q = Obj(root, "qr");
                if (q != null)
                {
                    int size = (int)Num(q, "size");
                    string modules = Str(q, "modules");
                    if (size > 0 && modules.Length == size * size)
                    {
                        s.Qr = new DashQr();
                        s.Qr.Size = size;
                        s.Qr.Modules = modules;
                    }
                }

                Dictionary<string, object> c = Obj(root, "credit");
                if (c != null)
                {
                    s.CreditText = Str(c, "text");
                    s.CreditUrl = Str(c, "url");
                }
                return s;
            }
            catch
            {
                return null;
            }
        }

        private static void ReadPhone(Dictionary<string, object> o, DashPhone p)
        {
            p.Id = Str(o, "id");
            p.Name = Str(o, "name");
            p.Model = Str(o, "model");
            p.Os = Str(o, "os");
            p.App = Str(o, "app");
            p.Link = Str(o, "link");
            p.Ip = Str(o, "ip");
            p.Since = Num(o, "since");
            p.LastLink = Str(o, "lastLink");
            p.LastSeen = Num(o, "lastSeen");
            p.Blocked = Bool(o, "blocked");
            if (p.Ip.Length == 0) p.Ip = Str(o, "lastIp");
        }

        private static object Get(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) ? v : null;
        }

        private static string Str(Dictionary<string, object> d, string key)
        {
            object v = Get(d, key);
            if (v == null) return "";
            return Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        private static bool Bool(Dictionary<string, object> d, string key)
        {
            object v = Get(d, key);
            return v is bool && (bool)v;
        }

        // JavaScriptSerializer yields int, long, decimal or double.
        private static long Num(Dictionary<string, object> d, string key)
        {
            object v = Get(d, key);
            if (v == null || v is bool || v is string) return 0;
            try
            {
                return Convert.ToInt64(Math.Floor(Convert.ToDouble(v, CultureInfo.InvariantCulture)));
            }
            catch
            {
                return 0;
            }
        }

        private static Dictionary<string, object> Obj(Dictionary<string, object> d, string key)
        {
            return Get(d, key) as Dictionary<string, object>;
        }

        private static List<Dictionary<string, object>> Objs(Dictionary<string, object> d, string key)
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            object[] arr = Get(d, key) as object[];
            if (arr == null)
            {
                System.Collections.ArrayList al = Get(d, key) as System.Collections.ArrayList;
                if (al != null) arr = al.ToArray();
            }
            if (arr == null) return list;
            foreach (object o in arr)
            {
                Dictionary<string, object> item = o as Dictionary<string, object>;
                if (item != null) list.Add(item);
            }
            return list;
        }
    }

    internal static class DashText
    {
        private const string Sep = " · ";

        // Floors, like the HTML ago(); negative counts as zero.
        public static string Ago(long ms)
        {
            long s = ms < 0 ? 0 : ms / 1000;
            if (s < 60) return DashLang.T("{0} detik", s);
            if (s < 3600) return DashLang.T("{0} menit", s / 60);
            if (s < 86400) return DashLang.T("{0} jam", s / 3600);
            return DashLang.T("{0} hari", s / 86400);
        }

        public static string LinkLabel(string link)
        {
            if (string.IsNullOrEmpty(link)) return "?";
            if (link == "wifi") return "Wi-Fi";
            if (link == "internet") return "Internet";
            if (link == "usb") return "USB";
            if (link == "tailscale") return "Tailscale";
            return link;
        }

        // "Siap" only once the tunnel answered from the internet; an address
        // alone can still be minutes away from working (Cloudflare).
        public static string InternetText(bool reachable, bool tunnel)
        {
            if (reachable) return DashLang.T("Siap");
            return DashLang.T(tunnel ? "Menunggu Cloudflare…" : "Menyiapkan…");
        }

        public static string Meta(DashPhone p)
        {
            List<string> parts = new List<string>();
            if (!string.IsNullOrEmpty(p.Model) && (p.Name == null || p.Name.IndexOf(p.Model, StringComparison.Ordinal) < 0)) parts.Add(p.Model);
            if (!string.IsNullOrEmpty(p.Os)) parts.Add(p.Os);
            if (!string.IsNullOrEmpty(p.App)) parts.Add("app " + p.App);
            return string.Join(Sep, parts.ToArray());
        }

        // A missing timestamp (0) drops its duration segment, as the HTML
        // ago() returns "" for 0.
        public static string OnlineLine(DashPhone p, long now)
        {
            string line = LinkLabel(p.Link);
            if (!string.IsNullOrEmpty(p.Ip) && p.Link != "internet") line += Sep + p.Ip;
            if (p.Since > 0) line += Sep + Ago(now - p.Since);
            string meta = Meta(p);
            if (meta.Length > 0) line += Sep + meta;
            return line;
        }

        public static string RecentLine(DashPhone d, long now)
        {
            string line = LinkLabel(d.LastLink);
            if (d.LastSeen > 0) line += Sep + DashLang.T("terakhir {0} lalu", Ago(now - d.LastSeen));
            string meta = Meta(d);
            if (meta.Length > 0) line += Sep + meta;
            return line;
        }

        // For a line that may wrap: breaks only between its parts, never inside
        // one ("Android 14") or before a separator.
        public static string Unbroken(string line)
        {
            return line.Replace(' ', '\u00a0').Replace("·\u00a0", "· ");
        }

        public static string Clock(long ts)
        {
            DateTime utc = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(ts);
            return utc.ToLocalTime().ToString("HH:mm:ss", CultureInfo.InvariantCulture);
        }

        public static string SizeMb(long bytes)
        {
            return (bytes / 1048576.0).ToString("0", CultureInfo.InvariantCulture);
        }
    }

    internal static class DashLayout
    {
        public const int TwoColumnMin = 860;
        public const int MaxContent = 960;

        public static bool TwoColumns(int contentWidthPx, float scale)
        {
            return contentWidthPx >= TwoColumnMin * scale;
        }
    }
}
