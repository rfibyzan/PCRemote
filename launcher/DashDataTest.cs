// DashDataTest.cs: checks DashState.Parse and DashText/DashLayout. Console
// program, run by launcher\build.bat and CI before PCRemote.exe is built:
//   csc /nologo /noconfig /target:exe /r:System.dll /r:System.Core.dll /r:System.Web.Extensions.dll /r:System.Windows.Forms.dll /out:DashDataTest.exe DashDataTest.cs DashData.cs DashClient.cs DashLang.cs
// Prints "DashDataTest: ok" and exits 0 when all cases pass.

using System;

namespace PCRemote
{
    internal static class DashDataTest
    {
        private static int failures;

        private static void Check(bool cond, string what)
        {
            if (!cond)
            {
                failures++;
                Console.WriteLine("FAIL: " + what);
            }
        }

        private static void Eq(string got, string want, string what)
        {
            Check(got == want, what + ": got [" + got + "] want [" + want + "]");
        }

        private const string Full = "{"
            + "\"name\":\"PC Rafi\",\"code\":\"123 456\",\"codeRaw\":\"123456\",\"ip\":\"192.168.1.2\","
            + "\"monitors\":2,\"version\":\"1.6.10\",\"checkText\":\"Terbaru\",\"restartSupported\":true,"
            + "\"lan\":true,\"internet\":false,\"tunnel\":true,\"now\":1796600000000,"
            + "\"phones\":["
            + "{\"id\":\"a\",\"name\":\"Galaxy S23\",\"model\":\"SM-S911B\",\"os\":\"Android 14\",\"app\":\"1.6.10\",\"link\":\"wifi\",\"ip\":\"192.168.1.5\",\"since\":1796599280000},"
            + "{\"id\":\"b\",\"name\":\"Pixel\",\"model\":\"\",\"os\":\"\",\"app\":\"\",\"link\":\"internet\",\"ip\":\"1.2.3.4\",\"since\":1796599000000}],"
            + "\"recent\":[{\"id\":\"c\",\"name\":\"Redmi\",\"model\":\"M1\",\"os\":\"Android 13\",\"app\":\"1.6.9\",\"lastLink\":\"usb\",\"lastSeen\":1796589200000,\"blocked\":true,\"firstSeen\":1796000000000,\"count\":4,\"lastIp\":\"192.168.1.9\"}],"
            + "\"log\":[{\"ts\":1796599900000,\"kind\":\"ok\",\"text\":\"t1\"},{\"ts\":1796599910000,\"kind\":\"warn\",\"text\":\"t2\"},{\"ts\":1796599920000,\"kind\":\"info\",\"text\":\"t3\"}],"
            + "\"autostart\":{\"available\":true,\"on\":false,\"reason\":\"x\"},"
            + "\"update\":{\"tag\":\"v1.7.0\",\"url\":\"u\",\"size\":25165824},"
            + "\"updateResult\":{\"ok\":true,\"tag\":\"v1.6.9\",\"at\":1796500000000},"
            + "\"qr\":{\"size\":3,\"modules\":\"101010110\"},"
            + "\"credit\":{\"text\":\"by Rafi\",\"url\":\"http://c\"}}";

        private static int Main()
        {
            DashLang.Use("id"); // not the language saved on this PC
            Check(DashClient.Classify(200, "application/json", Full) == DashProbe.Native, "Classify native");
            Check(DashClient.Classify(200, "text/html", "<!doctype html>") == DashProbe.OldAgent, "Classify html");
            Check(DashClient.Classify(404, "", "") == DashProbe.OldAgent, "Classify 404");
            Check(DashClient.Classify(500, "application/json", Full) == DashProbe.OldAgent, "Classify 500");
            Check(DashClient.Classify(0, "", "") == DashProbe.Down, "Classify down");

            Check(DashClient.ParseReply(200, "{\"ok\":true}") != null, "ParseReply 200");
            System.Collections.Generic.IDictionary<string, object> err = DashClient.ParseReply(409, "{\"ok\":false,\"error\":\"x\"}");
            Check(err != null && (string)err["error"] == "x", "ParseReply 409 keeps error");
            Check(DashClient.ParseReply(403, "Forbidden") == null, "ParseReply 403 text");
            Check(DashClient.ParseReply(0, "{\"ok\":true}") == null, "ParseReply status 0");

            Eq(DashText.Unbroken("Wi-Fi · 12 menit · Android 14"), "Wi-Fi\u00a0· 12\u00a0menit\u00a0· Android\u00a014", "Unbroken");

            Check(DashState.Parse(null) == null, "Parse(null)");
            Check(DashState.Parse("") == null, "Parse(empty)");
            Check(DashState.Parse("<!doctype html>") == null, "Parse(html)");
            Check(DashState.Parse("[1]") == null, "Parse(array)");

            DashState s = DashState.Parse(Full);
            Check(s != null, "Parse(full) not null");
            if (s != null)
            {
                Eq(s.Name, "PC Rafi", "Name");
                Eq(s.Code, "123 456", "Code");
                Eq(s.CodeRaw, "123456", "CodeRaw");
                Eq(s.Ip, "192.168.1.2", "Ip");
                Check(s.Monitors == 2, "Monitors");
                Eq(s.Version, "1.6.10", "Version");
                Eq(s.CheckText, "Terbaru", "CheckText");
                Check(s.RestartSupported, "RestartSupported");
                Check(s.Lan && !s.Internet, "Lan/Internet");
                Check(s.Tunnel, "Tunnel");
                Check(s.Now == 1796600000000L, "Now long");
                Check(s.Phones.Count == 2, "Phones count");
                Eq(s.Phones[0].Name, "Galaxy S23", "Phone0 name");
                Eq(s.Phones[0].Link, "wifi", "Phone0 link");
                Check(s.Phones[0].Since == 1796599280000L, "Phone0 since");
                Check(s.Recent.Count == 1 && s.Recent[0].Blocked, "Recent blocked");
                Eq(s.Recent[0].LastLink, "usb", "Recent lastLink");
                Check(s.Recent[0].LastSeen == 1796589200000L, "Recent lastSeen");
                Check(s.Log.Count == 3, "Log count");
                Eq(s.Log[1].Kind, "warn", "Log kind");
                Eq(s.Log[2].Text, "t3", "Log text");
                Check(s.Log[0].Ts == 1796599900000L, "Log ts");
                Check(s.Autostart != null && s.Autostart.Available && !s.Autostart.On, "Autostart");
                Eq(s.Autostart.Reason, "x", "Autostart reason");
                Check(s.Update != null && s.Update.Tag == "v1.7.0" && s.Update.Url == "u" && s.Update.Size == 25165824L, "Update");
                Check(s.UpdateResult != null && s.UpdateResult.Ok && s.UpdateResult.Tag == "v1.6.9" && s.UpdateResult.At == 1796500000000L, "UpdateResult");
                Check(s.Qr != null && s.Qr.Size == 3, "Qr");
                if (s.Qr != null)
                {
                    Check(s.Qr.Dark(0, 0), "Dark(0,0)");
                    Check(!s.Qr.Dark(0, 1), "Dark(0,1)");
                    Check(s.Qr.Dark(2, 1), "Dark(2,1)");
                }
                Eq(s.CreditText, "by Rafi", "CreditText");
                Eq(s.CreditUrl, "http://c", "CreditUrl");

                long now = s.Now;
                Eq(DashText.OnlineLine(s.Phones[0], now), "Wi-Fi · 192.168.1.5 · 12 menit · SM-S911B · Android 14 · app 1.6.10", "OnlineLine wifi");
                Eq(DashText.OnlineLine(s.Phones[1], now), "Internet · 16 menit", "OnlineLine internet");
                string rl = DashText.RecentLine(s.Recent[0], now);
                Check(rl.Contains("terakhir 3 jam lalu"), "RecentLine: " + rl);
                Check(rl.StartsWith("USB"), "RecentLine link: " + rl);

                // A missing timestamp (0) drops its segment, like the HTML ago().
                DashPhone p0 = new DashPhone();
                p0.Name = "Pixel";
                p0.Link = "wifi";
                p0.Ip = "192.168.1.7";
                p0.Os = "Android 14";
                Eq(DashText.OnlineLine(p0, now), "Wi-Fi · 192.168.1.7 · Android 14", "OnlineLine since 0");
                DashPhone r0 = new DashPhone();
                r0.Name = "Redmi";
                r0.LastLink = "internet";
                r0.Os = "Android 13";
                Eq(DashText.RecentLine(r0, now), "Internet · Android 13", "RecentLine lastSeen 0");
                r0.Os = "";
                Eq(DashText.RecentLine(r0, now), "Internet", "RecentLine lastSeen 0 no meta");
            }

            DashState bad = DashState.Parse("{\"qr\":{\"size\":3,\"modules\":\"1010\"}}");
            Check(bad != null && bad.Qr == null, "qr wrong length");
            DashState nq = DashState.Parse("{\"qr\":null}");
            Check(nq != null && nq.Qr == null, "qr null");
            DashState e = DashState.Parse("{}");
            Check(e != null, "{} not null");
            if (e != null)
            {
                Check(e.Phones.Count == 0 && e.Recent.Count == 0 && e.Log.Count == 0, "{} empty lists");
                Check(e.Autostart != null && !e.Autostart.Available, "{} autostart");
                Check(e.Update == null && e.UpdateResult == null && e.Qr == null, "{} null objects");
                Eq(e.Name, "", "{} name");
            }

            Eq(DashText.Ago(0), "0 detik", "Ago 0");
            Eq(DashText.Ago(59999), "59 detik", "Ago 59999");
            Eq(DashText.Ago(60000), "1 menit", "Ago 60000");
            Eq(DashText.Ago(3599999), "59 menit", "Ago 3599999");
            Eq(DashText.Ago(3600000), "1 jam", "Ago 3600000");
            Eq(DashText.Ago(86400000), "1 hari", "Ago 86400000");
            Eq(DashText.Ago(-5), "0 detik", "Ago -5");

            Eq(DashText.LinkLabel("wifi"), "Wi-Fi", "LinkLabel wifi");
            Eq(DashText.LinkLabel("internet"), "Internet", "LinkLabel internet");
            Eq(DashText.LinkLabel("usb"), "USB", "LinkLabel usb");
            Eq(DashText.LinkLabel("tailscale"), "Tailscale", "LinkLabel tailscale");
            Eq(DashText.InternetText(true, true), "Siap", "InternetText reachable");
            Eq(DashText.InternetText(false, true), "Menunggu Cloudflare…", "InternetText waiting");
            Eq(DashText.InternetText(false, false), "Menyiapkan…", "InternetText starting");
            Eq(DashText.LinkLabel("zzz"), "zzz", "LinkLabel other");
            Eq(DashText.LinkLabel(""), "?", "LinkLabel empty");

            DashPhone p = new DashPhone();
            p.Name = "Galaxy S23"; p.Model = "SM-S911B"; p.Os = "Android 14"; p.App = "1.6.10";
            Eq(DashText.Meta(p), "SM-S911B · Android 14 · app 1.6.10", "Meta");
            p.Name = "Xiaomi 2306EPN60G"; p.Model = "2306EPN60G";
            Eq(DashText.Meta(p), "Android 14 · app 1.6.10", "Meta model omitted");

            Eq(DashText.SizeMb(25165824), "24", "SizeMb");
            Check(DashText.Clock(0).Length == 8, "Clock format");

            Check(DashLayout.TwoColumns(860, 1f), "TwoColumns 860");
            Check(!DashLayout.TwoColumns(859, 1f), "TwoColumns 859");
            Check(DashLayout.TwoColumns(1290, 1.5f), "TwoColumns 1290@1.5");
            Check(!DashLayout.TwoColumns(1289, 1.5f), "TwoColumns 1289@1.5");

            if (failures == 0)
            {
                Console.WriteLine("DashDataTest: ok");
                return 0;
            }
            Console.WriteLine("DashDataTest: " + failures + " failure(s)");
            return 1;
        }
    }
}
