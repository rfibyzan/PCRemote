// DashLangTest.cs: checks the two languages of the dashboard (DashLang.cs).
// Console program, run in the launcher folder by build.bat and CI before
// PCRemote.exe is built. Prints "DashLangTest: ok" and exits 0 when every
// text in the sources has an English one, no translation is left over, and
// the sentences of the agent are recognised.

using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace PCRemote
{
    internal static class DashLangTest
    {
        private static int failures;

        private static void Check(bool cond, string what)
        {
            if (cond) return;
            failures++;
            Console.WriteLine("FAIL: " + what);
        }

        private static void Eq(string id, string want)
        {
            string got = DashLang.T(id);
            Check(got == want, "[" + id + "] became [" + got + "], want [" + want + "]");
        }

        private static string Holes(string s)
        {
            SortedDictionary<string, bool> found = new SortedDictionary<string, bool>(StringComparer.Ordinal);
            foreach (Match m in Regex.Matches(s, @"\{\w\}")) found[m.Value] = true;
            return string.Join(" ", new List<string>(found.Keys).ToArray());
        }

        private static string Read(string path)
        {
            return File.ReadAllText(path, Encoding.UTF8);
        }

        private static int Main()
        {
            DashLang.Use("id");
            Eq("Pengaturan", "Pengaturan");
            Check(DashLang.T("{0} menit", 5) == "5 menit", "template, Indonesian");
            DashLang.Use("en");
            Eq("Pengaturan", "Settings");
            Check(DashLang.T("{0} menit", 5) == "5 min", "template, English");
            Eq("Kalimat yang tidak dikenal.", "Kalimat yang tidak dikenal.");

            // What the agent writes (agent.rs, client.rs, autostart.rs, update.rs).
            Eq("Galaxy S23 terhubung via Wi-Fi (192.168.1.5)", "Galaxy S23 connected via Wi-Fi (192.168.1.5)");
            Eq("Galaxy S23 terhubung via Internet", "Galaxy S23 connected via Internet");
            Eq("Galaxy S23 diputus dari dashboard", "Galaxy S23 disconnected from the dashboard");
            Eq("Galaxy S23 keluar", "Galaxy S23 left");
            Eq("Galaxy S23 terputus (1006)", "Galaxy S23 disconnected (1006)");
            Eq("Galaxy S23 diblokir", "Galaxy S23 blocked");
            Eq("Galaxy S23 diblokir, koneksi ditolak (Wi-Fi)", "Galaxy S23 is blocked, connection refused (Wi-Fi)");
            Eq("Galaxy S23 dibuka blokirnya", "Galaxy S23 unblocked");
            Eq("Galaxy S23 dihapus dari daftar", "Galaxy S23 removed from the list");
            Eq("Kode salah dari perangkat via Wi-Fi", "Wrong code from a device via Wi-Fi");
            Eq("Kode salah dari Galaxy S23 via Internet", "Wrong code from Galaxy S23 via Internet");
            Eq("Galaxy S23: H.264 aktif (NVENC, 1920x1080)", "Galaxy S23: H.264 on (NVENC, 1920x1080)");
            Eq("Galaxy S23: HEVC aktif (NVENC, 1920x1080)", "Galaxy S23: HEVC on (NVENC, 1920x1080)");
            Eq("Diperbarui ke v1.7.0", "Updated to v1.7.0");
            Eq("Pembaruan ke v1.7.0 gagal (versi lama dipakai)", "Update to v1.7.0 failed (still on the old version)");
            Eq("Pembaruan gagal: Unduhan gagal (HTTP 404)", "Update failed: Download failed (HTTP 404)");
            Eq("Versi v1.7.0", "Version v1.7.0");
            Eq("Versi v1.7.0 · sudah terbaru (dicek pukul 14.05)", "Version v1.7.0 · up to date (checked at 14:05)");
            Eq("Versi v1.7.0 · v1.8.0 tersedia", "Version v1.7.0 · v1.8.0 available");
            Eq("Versi v1.7.0 · gagal mengecek pukul 09.30 (Tidak bisa menghubungi GitHub)", "Version v1.7.0 · check failed at 09:30 (can't reach GitHub)");
            Eq("Versi v1.7.0 · gagal mengecek pukul 09.30 (GitHub 403)", "Version v1.7.0 · check failed at 09:30 (GitHub 403)");
            Eq("Mengunduh 40% (9.6 / 24.0 MB)", "Downloading 40% (9.6 / 24.0 MB)");
            Eq("Gagal: Unduhan tidak lengkap", "Failed: Incomplete download");
            Eq("Nama di Task Manager: schtasks (csc tidak ada)", "Name in Task Manager: schtasks (no csc)");
            Eq("Task Scheduler \"PCRemote\" hilang", "The \"PCRemote\" task in Task Scheduler is missing");
            // Notes the dashboard puts together.
            Eq("Belum berubah, coba lagi. Sebab: Entri Startup hilang", "Not changed, try again. Reason: The Startup entry is missing");
            Eq("Belum terputus. Sebab: tidak diketahui. Coba lagi.", "Not disconnected. Reason: unknown. Try again.");
            Eq("Kode belum diganti, coba lagi. Sebab: agent tidak menjawab", "The code wasn't changed, try again. Reason: the agent doesn't answer");
            Eq("PCRemote di GitHub", "PCRemote on GitHub");

            // The table itself.
            StringBuilder all = new StringBuilder();
            foreach (string f in Directory.GetFiles(".", "*.cs"))
            {
                string name = Path.GetFileName(f);
                if (name != "DashLang.cs" && name != "DashLangTest.cs" && name != "DashDataTest.cs") all.Append(Read(f));
            }
            string launcher = all.ToString();
            string agentDir = Path.Combine("..", "runtime", "agent-rs", "src");
            foreach (string f in new string[] { "agent.rs", "client.rs", "autostart.rs", "update.rs", "web.rs", "proc.rs", "plan.rs", "dashboard.rs", "..\\assets\\dashboard.html" })
                all.Append(Read(Path.Combine(agentDir, f)));
            string sources = all.ToString();

            foreach (KeyValuePair<string, string> kv in DashLang.Table)
            {
                Check(kv.Value.Trim().Length > 0, "empty English text for [" + kv.Key + "]");
                string id = kv.Key;
                bool device = id == "Kode salah dari perangkat via {1}"; // no name to keep
                Check(device || Holes(id) == Holes(kv.Value), "placeholders differ: [" + id + "]");
                foreach (string s in new string[] { id, kv.Value })
                    Check(s.IndexOf('\u2014') < 0 && s.IndexOf('\u2013') < 0 && s.IndexOf("...", StringComparison.Ordinal) < 0, "dash or three dots in [" + s + "]");
                // The longest piece between placeholders must still be in use.
                string longest = "";
                foreach (string part in Regex.Split(id, @"\{\w\}")) if (part.Trim().Length > longest.Length) longest = part.Trim();
                string escaped = longest.Replace("\\", "\\\\").Replace("\"", "\\\"");
                bool used = sources.IndexOf(longest, StringComparison.Ordinal) >= 0 || sources.IndexOf(escaped, StringComparison.Ordinal) >= 0;
                if (!used && longest.EndsWith("Agent tidak menjawab, coba lagi.", StringComparison.Ordinal)) used = true; // FailedText + reason
                if (!used && longest.EndsWith(" Sebab:", StringComparison.Ordinal)) used = sources.IndexOf(longest.Substring(0, longest.Length - 7), StringComparison.Ordinal) >= 0;
                Check(used || device, "translation no longer used: [" + id + "]");
            }

            // Every text handed to DashLang.T, and every constant sentence.
            int seen = 0;
            foreach (Match call in Regex.Matches(launcher, @"DashLang\.T\((.*)"))
            {
                foreach (Match m in Regex.Matches(Argument(call.Groups[1].Value), "\"((?:[^\"\\\\]|\\\\.)*)\""))
                {
                    seen++;
                    Known(m.Groups[1].Value);
                }
            }
            foreach (Match m in Regex.Matches(Read("NativeDash.cs"), "const string \\w+ = \"([^\"]* [^\"]*)\"; *(// \\+)?"))
            {
                seen++;
                Known(m.Groups[1].Value + (m.Groups[2].Success ? "{t}" : ""));
            }
            Check(seen > 100, "only " + seen + " texts found in the sources");

            if (failures > 0) return 1;
            Console.WriteLine("DashLangTest: ok");
            return 0;
        }

        private static void Known(string text)
        {
            Check(DashLang.Table.ContainsKey(text), "no English text for [" + text + "]");
        }

        // The first argument of a call: up to its comma or closing bracket.
        private static string Argument(string rest)
        {
            int depth = 0;
            bool quoted = false;
            for (int i = 0; i < rest.Length; i++)
            {
                char c = rest[i];
                if (c == '\\' && quoted) i++;
                else if (c == '"') quoted = !quoted;
                else if (quoted) continue;
                else if (c == '(') depth++;
                else if (c == ')' && depth-- == 0) return rest.Substring(0, i);
                else if (c == ',' && depth == 0) return rest.Substring(0, i);
            }
            return rest;
        }
    }
}
