// Language of the PC dashboard: Indonesian (default) or English, chosen in the
// card "Pengaturan" and kept in the registry (HKCU\Software\PCRemote).
//
// The Indonesian sentence is the key, so a missing translation still reads as
// a real sentence. Entries may hold placeholders, because the agent sends
// finished sentences ("Pixel 8 terhubung via Wi-Fi"):
//   {0} {1}  any text, kept as it is (a phone's name, a version)
//   {t}      a text that is itself translated when it is known (a reason)
//   {h}      a time the agent wrote as "14.05": "14:05" in English
// DashLangTest.cs checks the table and the texts used in the sources.

using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;

namespace PCRemote
{
    internal static class DashLang
    {
        private const string KeyPath = @"Software\PCRemote";
        private const string ValueName = "Language";

        public static readonly string[] Codes = { "id", "en" };
        public static readonly string[] Names = { "Indonesia", "English" };

        private static bool loaded, english;

        // Raised on the UI thread after Set changed the language.
        public static event EventHandler Changed;

        public static bool English
        {
            get
            {
                if (!loaded) Use(Read());
                return english;
            }
        }

        public static int Index
        {
            get { return English ? 1 : 0; }
        }

        // For tests and pictures: a language for this process, not saved.
        public static void Use(string code)
        {
            loaded = true;
            english = code == "en";
        }

        public static void Set(string code)
        {
            bool was = English;
            Use(code);
            if (was == english) return;
            Save(code);
            EventHandler h = Changed;
            if (h != null) h(null, EventArgs.Empty);
        }

        private static string Read()
        {
            try
            {
                using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(KeyPath))
                    return k == null ? "id" : k.GetValue(ValueName) as string;
            }
            catch (Exception)
            {
                return "id";
            }
        }

        private static void Save(string code)
        {
            try
            {
                using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(KeyPath))
                    k.SetValue(ValueName, code);
            }
            catch (Exception)
            {
                // Kept for this run only.
            }
        }

        public static string T(string text)
        {
            return English ? ToEnglish(text) : text;
        }

        // A template with values: T("{0} menit", 5).
        public static string T(string template, params object[] args)
        {
            string en;
            if (!English || !Table.TryGetValue(template, out en)) en = template;
            return string.Format(System.Globalization.CultureInfo.InvariantCulture, en, args);
        }

        public static string ToEnglish(string text)
        {
            if (string.IsNullOrEmpty(text)) return text;
            string en;
            if (Table.TryGetValue(text, out en)) return en;
            foreach (Template t in Templates)
            {
                Match m = t.Pattern.Match(text);
                if (m.Success) return t.Fill(m);
            }
            return text;
        }

        private sealed class Template
        {
            private static readonly Regex Hole = new Regex(@"\{(\w)\}");
            public readonly Regex Pattern;
            public readonly int Fixed; // length without placeholders
            private readonly string en;

            public Template(string id, string en)
            {
                this.en = en;
                Fixed = Hole.Replace(id, "").Length;
                StringBuilder p = new StringBuilder("^");
                int at = 0;
                foreach (Match m in Hole.Matches(id))
                {
                    p.Append(Regex.Escape(id.Substring(at, m.Index - at)));
                    p.Append("(?<p").Append(m.Groups[1].Value).Append(">.+?)");
                    at = m.Index + m.Length;
                }
                Pattern = new Regex(p.Append(Regex.Escape(id.Substring(at))).Append('$').ToString(), RegexOptions.CultureInvariant | RegexOptions.Singleline);
            }

            public string Fill(Match found)
            {
                return Hole.Replace(en, delegate(Match m)
                {
                    string name = m.Groups[1].Value, v = found.Groups["p" + name].Value;
                    return name == "t" ? ToEnglish(v) : name == "h" ? v.Replace('.', ':') : v;
                });
            }
        }

        private static List<Template> templates;

        // Longest first: "Blokir {0}?" is tried before "Blokir {0}".
        private static List<Template> Templates
        {
            get
            {
                if (templates == null)
                {
                    List<Template> list = new List<Template>();
                    foreach (KeyValuePair<string, string> kv in Table)
                        if (kv.Key.IndexOf('{') >= 0) list.Add(new Template(kv.Key, kv.Value));
                    list.Sort(delegate(Template a, Template b) { return b.Fixed.CompareTo(a.Fixed); });
                    templates = list;
                }
                return templates;
            }
        }

        public static readonly Dictionary<string, string> Table = new Dictionary<string, string>
        {
            // Window
            { "Tutup", "Close" },
            { "Maksimalkan", "Maximize" },
            { "Minimalkan", "Minimize" },
            { "Pulihkan", "Restore" },
            { "Tekan", "Press" },
            { "Pilih", "Select" },
            { "Batal", "Cancel" },

            // Tray and start (PCRemote.cs)
            { "Buka dashboard", "Open dashboard" },
            { "Tutup PC Remote", "Close PC Remote" },
            { "PC Remote berjalan. Klik di sini untuk membuka dashboard dan kode pairing.", "PC Remote is running. Click here to open the dashboard and the pairing code." },
            { "Memulai ulang agent…", "Restarting the agent…" },
            { "Simpan PCRemote.exe di folder yang sama dengan folder runtime.", "Keep PCRemote.exe in the same folder as the runtime folder." },
            { "PC Remote belum bisa dijalankan. Sebab: {0}", "PC Remote couldn't start. Reason: {0}" },
            { "PC Remote yang lama belum bisa diganti. Tutup lewat Task Manager, lalu coba lagi.", "The old PC Remote couldn't be replaced. Close it in Task Manager, then try again." },

            // Agent not reachable
            { "Menghubungkan ke agent…", "Connecting to the agent…" },
            { "Agent belum menjawab. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.", "The agent hasn't answered. Right-click the PC Remote icon in the tray, then choose Restart agent." },
            { "Agent tidak menjawab. Coba lagi sebentar lagi, atau klik Mulai ulang.", "The agent doesn't answer. Try again in a moment, or click Restart." },
            { "Agent tidak menjawab. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.", "The agent doesn't answer. Right-click the PC Remote icon in the tray, then choose Restart agent." },
            { "agent tidak menjawab", "the agent doesn't answer" },
            { "tidak diketahui", "unknown" },

            // Pairing
            { "Pasangkan HP", "Pair a phone" },
            { "Scan QR dari aplikasi di HP, atau ketik kodenya. Cukup sekali untuk setiap HP.", "Scan the QR code in the phone app, or type the code. Once per phone is enough." },
            { "Kode pairing", "Pairing code" },
            { "Salin", "Copy" },
            { "Tersalin", "Copied" },
            { "Coba lagi", "Try again" },
            { "Salin kode pairing", "Copy pairing code" },
            { "Kode pairing tersalin", "Pairing code copied" },
            { "Kode belum tersalin. Coba lagi.", "The code wasn't copied. Try again." },
            { "Kode QR pairing", "Pairing QR code" },
            { "QR belum tersedia. Ketik kode pairing di HP.", "No QR code yet. Type the pairing code on the phone." },
            { "Wi-Fi lokal", "Local Wi-Fi" },
            { "Layar", "Screens" },
            { "Siap", "Ready" },
            { "Siap · {0}", "Ready · {0}" },
            { "Belum ada jaringan", "No network yet" },
            { "Menunggu Cloudflare…", "Waiting for Cloudflare…" },
            { "Menyiapkan…", "Getting ready…" },
            { "{0} monitor", "{0} connected" },

            // Phones
            { "{0} HP terhubung", "Phones connected: {0}" },
            { "HP terhubung", "Connected phones" },
            { "HP yang sedang memakai PC ini.", "Phones using this PC now." },
            { "Belum ada HP terhubung. Buka aplikasi PC Remote di HP, lalu scan QR di atas.", "No phone is connected. Open the PC Remote app on the phone, then scan the QR code above." },
            { "Putuskan", "Disconnect" },
            { "Putuskan {0}", "Disconnect {0}" },
            { "Aksi lain untuk {0}", "More actions for {0}" },
            { "Riwayat HP", "Phone history" },
            { "HP sebelumnya ({0})", "Previous phones ({0})" },
            { "Belum ada HP lain. HP yang pernah tersambung muncul di sini.", "No other phones yet. Phones that connected before show up here." },
            { "Diblokir", "Blocked" },
            { "Blokir", "Block" },
            { "Blokir {0}", "Block {0}" },
            { "Buka blokir", "Unblock" },
            { "Buka blokir {0}", "Unblock {0}" },
            { "Hapus", "Remove" },
            { "Hapus {0} dari daftar", "Remove {0} from the list" },
            { "Blokir {0}?", "Block {0}?" },
            { "HP ini terputus dan tidak bisa tersambung lagi sampai blokirnya dibuka.", "This phone is disconnected and can't connect again until you unblock it." },
            { "Blokir HP", "Block phone" },
            { "Hapus {0} dari daftar?", "Remove {0} from the list?" },
            { "Blokirnya ikut terhapus, jadi HP ini bisa tersambung lagi dengan kode pairing.", "This also removes the block, so the phone can connect again with the pairing code." },
            { "HP ini muncul lagi di daftar kalau nanti tersambung.", "The phone shows up in the list again when it connects." },
            { "Hapus HP", "Remove phone" },
            { "Belum terputus. Agent tidak menjawab, coba lagi.", "Not disconnected. The agent doesn't answer, try again." },
            { "Belum diblokir. Agent tidak menjawab, coba lagi.", "Not blocked. The agent doesn't answer, try again." },
            { "Blokir belum dibuka. Agent tidak menjawab, coba lagi.", "Not unblocked. The agent doesn't answer, try again." },
            { "Belum dihapus. Agent tidak menjawab, coba lagi.", "Not removed. The agent doesn't answer, try again." },
            { "Belum terputus. Sebab: {t}. Coba lagi.", "Not disconnected. Reason: {t}. Try again." },
            { "Belum diblokir. Sebab: {t}. Coba lagi.", "Not blocked. Reason: {t}. Try again." },
            { "Blokir belum dibuka. Sebab: {t}. Coba lagi.", "Not unblocked. Reason: {t}. Try again." },
            { "Belum dihapus. Sebab: {t}. Coba lagi.", "Not removed. Reason: {t}. Try again." },
            { "{0} detik", "{0} s" },
            { "{0} menit", "{0} min" },
            { "{0} jam", "{0} h" },
            { "{0} hari", "{0} d" },
            { "terakhir {0} lalu", "last seen {0} ago" },

            // Log (runtime/agent/src/index.js)
            { "Log koneksi", "Connection log" },
            { "Belum ada catatan. HP yang tersambung atau terputus tercatat di sini.", "Nothing logged yet. Phones that connect or disconnect are listed here." },
            { "{0} terhubung via {1}", "{0} connected via {1}" },
            { "{0} diputus dari dashboard", "{0} disconnected from the dashboard" },
            { "{0} keluar", "{0} left" },
            { "{0} terputus ({1})", "{0} disconnected ({1})" },
            { "{0} diblokir", "{0} blocked" },
            { "{0} diblokir, koneksi ditolak ({1})", "{0} is blocked, connection refused ({1})" },
            { "{0} dibuka blokirnya", "{0} unblocked" },
            { "{0} dihapus dari daftar", "{0} removed from the list" },
            { "Kode salah dari perangkat via {1}", "Wrong code from a device via {1}" },
            { "Kode salah dari {0} via {1}", "Wrong code from {0} via {1}" },
            { "{0}: H.264 aktif ({1})", "{0}: H.264 on ({1})" },
            { "Kode baru dibuat, semua HP diputus", "New code created, all phones disconnected" },
            { "Agent dimulai ulang dari dashboard", "Agent restarted from the dashboard" },
            { "Mulai otomatis dinyalakan", "Automatic start turned on" },
            { "Mulai otomatis dimatikan", "Automatic start turned off" },
            { "Memperbarui ke {0}", "Updating to {0}" },
            { "Diperbarui ke {0}", "Updated to {0}" },
            { "Pembaruan ke {0} gagal (versi lama dipakai)", "Update to {0} failed (still on the old version)" },
            { "Pembaruan gagal: {t}", "Update failed: {t}" },

            // Settings
            { "Pengaturan", "Settings" },
            { "Bahasa", "Language" },
            { "Bahasa dashboard", "Dashboard language" },
            { "Mulai bersama Windows", "Start with Windows" },
            { "PC Remote terbuka sendiri setelah kamu masuk ke Windows.", "PC Remote opens on its own after you sign in to Windows." },
            { "Belum berubah, coba lagi. Sebab: {t}", "Not changed, try again. Reason: {t}" },
            { "PCRemote.exe tidak ditemukan di folder ini", "PCRemote.exe is not in this folder" },
            { "Hanya di Windows", "Only on Windows" },
            { "Memeriksa…", "Checking…" },
            { "Dimatikan di Task Manager › Startup", "Turned off in Task Manager › Startup" },
            { "Entri Startup hilang", "The Startup entry is missing" },
            { "Task Scheduler \"PCRemote\" hilang", "The \"PCRemote\" task in Task Scheduler is missing" },
            { "Nama di Task Manager: schtasks ({t})", "Name in Task Manager: schtasks ({t})" },
            { "csc tidak ada", "no csc" },
            { "sumber helper tidak ada", "no helper source" },
            { "kompilasi gagal", "compiling failed" },
            { "status tidak berubah", "the setting didn't change" },
            { "Mulai ulang agent", "Restart agent" },
            { "Mulai ulang", "Restart" },
            { "Memulai…", "Starting…" },
            { "HP tersambung lagi sendiri dalam beberapa detik.", "Phones reconnect on their own within seconds." },
            { "Hanya bisa jika PC Remote dibuka lewat PCRemote.exe atau start.bat.", "Only works when PC Remote was opened with PCRemote.exe or start.bat." },
            { "Agent tidak dijalankan lewat PCRemote.exe / start.bat", "The agent was not started by PCRemote.exe / start.bat" },
            { "Agent berhenti, lalu dijalankan lagi…", "The agent stops, then starts again…" },
            { "Agent belum kembali. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.", "The agent isn't back yet. Right-click the PC Remote icon in the tray, then choose Restart agent." },
            { "Belum dimulai ulang, coba lagi. Sebab: {t}", "Not restarted, try again. Reason: {t}" },

            // Updates
            { "Pembaruan", "Updates" },
            { "Cek", "Check" },
            { "Mengecek…", "Checking…" },
            { "Cek pembaruan", "Check for updates" },
            { "Belum bisa mengecek. Periksa internet PC, lalu coba lagi.", "Can't check yet. Check the PC's internet, then try again." },
            { "Versi dev (git). Perbarui dengan git pull.", "Dev version (git). Update with git pull." },
            { "Versi {0}", "Version {0}" },
            { "Versi {0} · gagal mengecek pukul {h} ({t})", "Version {0} · check failed at {h} ({t})" },
            { "Versi {0} · {1} tersedia", "Version {0} · {1} available" },
            { "Versi {0} · sudah terbaru (dicek pukul {h})", "Version {0} · up to date (checked at {h})" },
            { "Tidak ada respons dari GitHub", "no answer from GitHub" },
            { "Tidak bisa menghubungi GitHub", "can't reach GitHub" },
            { "Catatan rilis", "Release notes" },
            { "Perbarui sekarang", "Update now" },
            { "Memperbarui…", "Updating…" },
            { "Versi baru {0} tersedia", "New version {0} available" },
            { "Unduh dan pasang otomatis ({0} MB). Pengaturan dan pairing tetap.", "Downloads and installs by itself ({0} MB). Settings and pairing stay." },
            { "PC Remote sudah diperbarui ke {0}", "PC Remote is updated to {0}" },
            { "Pembaruan ke {0} gagal, jadi versi lama dipakai lagi. Sebabnya ada di update.log di folder PC Remote.", "The update to {0} failed, so the old version is back. The reason is in update.log in the PC Remote folder." },
            { "Perbarui PC Remote ke {0}?", "Update PC Remote to {0}?" },
            { "HP akan terputus sebentar, lalu tersambung lagi otomatis.", "Phones disconnect for a moment, then reconnect by themselves." },
            { "Memasang, PC Remote akan mulai ulang…", "Installing, PC Remote will restart…" },
            { "PC Remote belum kembali. Buka lagi PCRemote.exe. Catatannya ada di update.log di folder PC Remote.", "PC Remote isn't back yet. Open PCRemote.exe again. The details are in update.log in the PC Remote folder." },
            { "Belum diperbarui, coba lagi. Sebab: {t}", "Not updated, try again. Reason: {t}" },
            { "Mengunduh {0}% ({1} / {2} MB)", "Downloading {0}% ({1} / {2} MB)" },
            { "Mengunduh {0} MB", "Downloading {0} MB" },
            { "Membuka paket…", "Unpacking…" },
            { "Gagal: {t}", "Failed: {t}" },
            { "Versi git: perbarui dengan git pull", "Git version: update with git pull" },
            { "Tidak ada versi baru", "There is no new version" },
            { "Rilis ini tidak punya paket Windows", "This release has no Windows package" },
            { "Hanya untuk Windows", "Windows only" },
            { "apply-update.ps1 tidak ditemukan", "apply-update.ps1 is missing" },
            { "Unduhan gagal (HTTP {0})", "Download failed (HTTP {0})" },
            { "Unduhan tidak lengkap", "Incomplete download" },
            { "Paket pembaruan tidak berisi runtime\\agent", "The update package has no runtime\\agent" },
            { "Versi paket ({0}) tidak sama dengan {1}", "The package version ({0}) is not {1}" },

            { "{0} di GitHub", "{0} on GitHub" },

            // New pairing code
            { "Buat kode pairing baru", "Create a new pairing code" },
            { "Buat kode pairing baru?", "Create a new pairing code?" },
            { "Buat kode baru", "Create new code" },
            { "Semua HP yang sudah dipasangkan harus pairing ulang.", "Every paired phone has to pair again." },
            { "Kode lama langsung tidak berlaku. Semua HP terputus dan harus dipasangkan lagi dengan kode baru.", "The old code stops working at once. All phones disconnect and have to pair again with the new code." },
            { "Kode baru sudah dibuat. Pasangkan lagi HP dengan kode di atas.", "The new code is ready. Pair the phones again with the code above." },
            { "Kode belum diganti, coba lagi. Sebab: {t}", "The code wasn't changed, try again. Reason: {t}" },
        };
    }
}
