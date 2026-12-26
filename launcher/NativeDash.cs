// NativeDash.cs: the native (WinForms) dashboard page shown in DashForm.Content
// instead of the WebView2 HTML dashboard. Same functions and texts as the HTML
// dashboard in runtime/agent-rs/assets/dashboard.html; layout from the mockup
// (docs/mockups/redesign-shadcn.png, middle frame): header, update banner,
// "Pasangkan HP" card, then two columns (HP terhubung + Log | Pengaturan +
// Buat kode pairing baru) or one column below 860 px of content width.
//
// Apply(state) runs every 2 s. It only re-assigns texts that changed and only
// rebuilds the device rows when the devices themselves changed (ids, names,
// blocked), so scroll position, the selected tab, an open menu or confirm,
// the sticky autostart error and the busy texts of running actions survive.
// All sizes are pixels × scale; AutoScaleMode is None everywhere.
//
// Motion (DashMotion.cs) shows a change of state and nothing else: the 2 s
// refresh never moves the layout, only a text that really changed swaps.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PCRemote
{
    internal sealed class NativeDash : UserControl
    {
        private const string ConnectingText = "Menghubungkan ke agent…";
        private const string StillConnectingText = "Agent belum menjawab. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.";
        private const int StillConnectingAfter = 5; // empty polls (about 10 s)
        private const string NoAgentText = "Agent tidak menjawab. Coba lagi sebentar lagi, atau klik Mulai ulang.";
        private const string RestartNoAgent = "Agent tidak menjawab. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.";
        private const string RestartText = "HP tersambung lagi sendiri dalam beberapa detik.";
        private const string RestartUnsupported = "Hanya bisa jika PC Remote dibuka lewat PCRemote.exe atau start.bat.";
        private const string RestartRunning = "Agent berhenti, lalu dijalankan lagi…";
        private const string RestartGaveUp = "Agent belum kembali. Klik kanan ikon PC Remote di tray, lalu pilih Mulai ulang agent.";
        private const string KeyText = "Semua HP yang sudah dipasangkan harus pairing ulang.";
        private const string KeyDone = "Kode baru sudah dibuat. Pasangkan lagi HP dengan kode di atas.";
        private const string KeyFailed = "Kode belum diganti, coba lagi. Sebab: "; // + the reason
        private const string UpdateInstalling = "Memasang, PC Remote akan mulai ulang…";
        private const string UpdateGaveUp = "PC Remote belum kembali. Buka lagi PCRemote.exe. Catatannya ada di update.log di folder PC Remote.";
        private const int RestartGiveUpTicks = 60;
        private const int UpdateGiveUpTicks = 900;

        private enum BannerKind { None, ResultOk, ResultFailed, Update }

        private readonly float scale;
        private readonly DashClient client;
        private readonly Font fHead, fTitle, fBody, fSmall, fCode, fMono;

        // Scrolled surface: NativeDash scrolls `page`; `body` (everything under
        // the header) is disabled, i.e. drawn greyed, while the agent is away.
        private readonly Panel page, body;
        private readonly Txt head, headSub, connecting;
        private readonly CountBadge count;

        private readonly Tinted banner;
        private readonly GlyphIcon bannerIcon;
        private readonly Txt bannerTitle, bannerSub;
        private readonly LinkText bannerLink;
        private readonly DashButton updateBtn;

        private readonly DashCard pairCard;
        private readonly Txt pairTitle, pairDesc, codeLabel, code;
        private readonly DashButton copyBtn;
        private readonly Control pairRule;
        private readonly Txt[] statusLabel = new Txt[3], statusValue = new Txt[3];
        private readonly DashQrBox qr;

        private readonly DashCard phonesCard;
        private readonly Txt phonesTitle, phonesDesc, phonesEmpty;
        private readonly Control phonesEmptyRule;
        private readonly List<Row> phoneRows = new List<Row>();

        private readonly DashCard logCard;
        private readonly DashTabs tabs;
        private readonly DarkScrollPanel logScroll;
        private readonly LogView logView;
        private readonly Txt recentEmpty;
        private readonly Control recentEmptyRule;
        private readonly List<Row> recentRows = new List<Row>();

        private readonly DashCard setCard;
        private readonly Txt setTitle;
        private readonly Control[] setRules = new Control[4];
        private readonly Txt autoTitle, autoSub, autoNote, restartTitle, restartSub, checkTitle, checkSub, langTitle;
        private readonly DashSwitch autoSwitch;
        private readonly DashButton restartBtn, checkBtn;
        private readonly DashTabs langTabs;

        private readonly DashCard keyCard;
        private readonly Txt keyTitle, keyDesc;
        private readonly DashButton keyBtn;

        private readonly LinkText credit;

        private readonly Timer copyTimer, restartTimer, updateTimer;

        private DashState last;
        private BannerKind bannerKind = BannerKind.None;
        private string bannerTag = "", updateUrl = "", creditUrl = "", codeRaw = "";
        private string phonesKey, recentKey, logKey;

        private DashMenu menu;
        private bool modalOpen, hasPending, laying;
        private int emptyPolls;
        private bool keyBusy, keyFailed;
        private string keyNote; // null = KeyText

        // Why the last action on a phone failed, shown in that phone's row
        // until the next action on it.
        private readonly Dictionary<string, string> rowErrors = new Dictionary<string, string>();
        private DashState pending;

        private bool autoBusy;
        private string autoError;
        private bool restartRunning, restartProbe, restartWasDown, restartNoteClears;
        private int restartTicks;
        private string restartNote;
        private bool checkRunning;
        private string checkNote, checkNoteBase;
        private bool updateRunning, updateProbe, updateWasDown;
        private int updateTicks;
        private string updateNote, updateLabel = "Perbarui sekarang";

        public NativeDash(float scale, DashClient client)
        {
            this.scale = scale > 0f ? scale : 1f;
            this.client = client;
            float s = this.scale;
            // 24 / 16 / 14 / 13 px, plus mono 40 (the code) and 12 (the log).
            fHead = DashTheme.Ui(18f * s, true);
            fTitle = DashTheme.Ui(12f * s, true);
            fBody = DashTheme.Ui(10.5f * s, false);
            fSmall = DashTheme.Ui(9.75f * s, false);
            fCode = DashTheme.Mono(30f * s, true);
            fMono = DashTheme.Mono(9f * s, false);

            AutoScaleMode = AutoScaleMode.None;
            AutoScroll = true;
            BackColor = DashTheme.Bg;
            ForeColor = DashTheme.Text;
            Font = fBody;
            DoubleBuffered = true;

            page = new Panel();
            page.BackColor = DashTheme.Bg;
            Controls.Add(page);

            head = AddTxt(page, fHead, DashTheme.Text, "PC Remote");
            headSub = AddTxt(page, fSmall, DashTheme.Muted, "");
            count = new CountBadge(s);
            count.Font = fSmall;
            SetShown(count, false);
            page.Controls.Add(count);
            connecting = AddTxt(page, fSmall, DashTheme.Muted, "");
            connecting.Dot = DashTheme.Yellow;
            connecting.Pulse = true;
            connecting.Wrap = true;
            SetShown(connecting, false);

            body = new Panel();
            body.BackColor = DashTheme.Bg;
            SetShown(body, false);
            page.Controls.Add(body);

            // Banner
            banner = new Tinted(s);
            SetShown(banner, false);
            body.Controls.Add(banner);
            bannerIcon = new GlyphIcon(s, DashIcon.Download);
            banner.Controls.Add(bannerIcon);
            bannerTitle = AddTxt(banner, fBody, DashTheme.Text, "");
            bannerSub = AddTxt(banner, fSmall, DashTheme.Muted, "");
            bannerSub.Wrap = true;
            bannerLink = new LinkText(s, "", fBody, DashTheme.Text);
            bannerLink.Click += delegate { OpenUrl(updateUrl); };
            banner.Controls.Add(bannerLink);
            updateBtn = new DashButton(s, "", DashButtonKind.Primary);
            updateBtn.Click += delegate { StartUpdate(); };
            banner.Controls.Add(updateBtn);

            // Pasangkan HP
            pairCard = AddCard();
            pairTitle = AddTxt(pairCard, fTitle, DashTheme.Text, "");
            pairDesc = AddTxt(pairCard, fSmall, DashTheme.Muted, "");
            pairDesc.Wrap = true;
            codeLabel = AddTxt(pairCard, fSmall, DashTheme.Muted, "");
            code = AddTxt(pairCard, fCode, DashTheme.Text, "");
            copyBtn = new DashButton(s, "", DashButtonKind.Normal);
            copyBtn.Icon = DashIcon.Copy;
            copyBtn.Grows = true;
            copyBtn.Click += delegate { Copy(); };
            pairCard.Controls.Add(copyBtn);
            pairRule = AddRule(pairCard);
            for (int i = 0; i < 3; i++)
            {
                statusLabel[i] = AddTxt(pairCard, fSmall, DashTheme.Muted, "");
                statusValue[i] = AddTxt(pairCard, fBody, DashTheme.Text, "");
                statusValue[i].Swap = true;
            }
            qr = new DashQrBox(s);
            pairCard.Controls.Add(qr);

            // HP terhubung
            phonesCard = AddCard();
            phonesTitle = AddTxt(phonesCard, fTitle, DashTheme.Text, "");
            phonesDesc = AddTxt(phonesCard, fSmall, DashTheme.Muted, "");
            phonesEmptyRule = AddRule(phonesCard);
            phonesEmpty = AddTxt(phonesCard, fSmall, DashTheme.Muted, "");
            phonesEmpty.Wrap = true;

            // Log koneksi | HP sebelumnya
            logCard = AddCard();
            tabs = new DashTabs(s);
            tabs.Items = new string[] { "", "" };
            tabs.SelectedChanged += delegate { Relayout(); };
            logCard.Controls.Add(tabs);
            logScroll = new DarkScrollPanel(s);
            logScroll.AutoScroll = true;
            logScroll.BackColor = DashTheme.Card;
            logCard.Controls.Add(logScroll);
            logCard.Paint += delegate(object o, PaintEventArgs e) { if (Shown(logScroll)) logScroll.PaintRing(e.Graphics); };
            logView = new LogView(s, fMono, fSmall);
            logScroll.Controls.Add(logView);
            recentEmptyRule = AddRule(logCard);
            recentEmpty = AddTxt(logCard, fSmall, DashTheme.Muted, "");
            recentEmpty.Wrap = true;

            // Pengaturan
            setCard = AddCard();
            setTitle = AddTxt(setCard, fTitle, DashTheme.Text, "");
            for (int i = 0; i < setRules.Length; i++) setRules[i] = AddRule(setCard);
            autoTitle = AddTxt(setCard, fBody, DashTheme.Text, "");
            autoTitle.Click += delegate { autoSwitch.Press(); }; // the label is part of the switch
            autoSub = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            autoSub.Wrap = true;
            autoNote = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            autoNote.Wrap = true;
            autoSwitch = new DashSwitch(s);
            autoSwitch.Enabled = false;
            autoSwitch.CheckedChanged += delegate { ToggleAutostart(); };
            setCard.Controls.Add(autoSwitch);
            restartTitle = AddTxt(setCard, fBody, DashTheme.Text, "");
            restartSub = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            restartSub.Wrap = true;
            restartSub.Swap = true;
            restartBtn = new DashButton(s, "", DashButtonKind.Normal);
            restartBtn.Click += delegate { StartRestart(); };
            setCard.Controls.Add(restartBtn);
            checkTitle = AddTxt(setCard, fBody, DashTheme.Text, "");
            checkSub = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            checkSub.Wrap = true;
            checkSub.Swap = true;
            checkBtn = new DashButton(s, "", DashButtonKind.Normal);
            checkBtn.Click += delegate { StartCheck(); };
            setCard.Controls.Add(checkBtn);
            langTitle = AddTxt(setCard, fBody, DashTheme.Text, "");
            langTabs = new DashTabs(s);
            langTabs.Choice = true;
            langTabs.Items = DashLang.Names;
            langTabs.Selected = DashLang.Index;
            langTabs.SelectedChanged += delegate { DashLang.Set(DashLang.Codes[langTabs.Selected]); };
            setCard.Controls.Add(langTabs);

            // Buat kode pairing baru
            keyCard = AddCard();
            keyTitle = AddTxt(keyCard, fTitle, DashTheme.DangerText, "");
            keyDesc = AddTxt(keyCard, fSmall, DashTheme.Muted, "");
            keyDesc.Wrap = true;
            keyDesc.Swap = true;
            keyBtn = new DashButton(s, "", DashButtonKind.Danger);
            keyBtn.Click += delegate { Revoke(); };
            keyCard.Controls.Add(keyBtn);

            credit = new LinkText(s, "", fSmall, DashTheme.Muted);
            credit.Click += delegate { OpenUrl(creditUrl); };
            body.Controls.Add(credit);

            copyTimer = new Timer();
            copyTimer.Interval = 1500;
            copyTimer.Tick += delegate
            {
                copyTimer.Stop();
                copyBtn.Change(DashLang.T("Salin"), DashIcon.Copy, DashButtonKind.Normal);
            };
            restartTimer = new Timer();
            restartTimer.Interval = 1000;
            restartTimer.Tick += delegate { RestartTick(); };
            updateTimer = new Timer();
            updateTimer.Interval = 1000;
            updateTimer.Tick += delegate { UpdateTick(); };

            ApplyTexts();
            DashLang.Changed += OnLanguage;
            Relayout();
        }

        // -------------------------------------------------------- language

        private void OnLanguage(object sender, EventArgs e)
        {
            if (IsDisposed) return;
            langTabs.Selected = DashLang.Index;
            ApplyTexts();
            // The rows and the log hold translated text: build them again.
            phonesKey = recentKey = logKey = null;
            if (last != null && body.Enabled) Apply(last);
            Relayout();
        }

        // Every fixed text of the page. What follows the agent's state is set
        // by Apply; notes are kept in Indonesian and translated when shown.
        private void ApplyTexts()
        {
            connecting.Set(DashLang.T(emptyPolls > StillConnectingAfter ? StillConnectingText : ConnectingText));

            bannerLink.Set(DashLang.T("Catatan rilis"));
            updateBtn.Reserve = DashLang.T("Memperbarui…");
            ShowUpdateLabel();

            pairTitle.Set(DashLang.T("Pasangkan HP"));
            pairDesc.Set(DashLang.T("Scan QR dari aplikasi di HP, atau ketik kodenya. Cukup sekali untuk setiap HP."));
            codeLabel.Set(DashLang.T("Kode pairing"));
            copyTimer.Stop();
            copyBtn.Change(DashLang.T("Salin"), DashIcon.Copy, DashButtonKind.Normal);
            copyBtn.AccessibleName = DashLang.T("Salin kode pairing");
            statusLabel[0].Set(DashLang.T("Wi-Fi lokal"));
            statusLabel[1].Set("Internet");
            statusLabel[2].Set(DashLang.T("Layar"));
            qr.AccessibleName = DashLang.T("Kode QR pairing");
            qr.Invalidate();

            phonesTitle.Set(DashLang.T("HP terhubung"));
            phonesDesc.Set(DashLang.T("HP yang sedang memakai PC ini."));
            phonesEmpty.Set(DashLang.T("Belum ada HP terhubung. Buka aplikasi PC Remote di HP, lalu scan QR di atas."));

            tabs.AccessibleName = DashLang.T("Riwayat HP");
            tabs.SetText(0, DashLang.T("Log koneksi"));
            tabs.SetText(1, DashLang.T("HP sebelumnya ({0})", recentRows.Count));
            logScroll.AccessibleName = DashLang.T("Log koneksi");
            logView.TextsChanged();
            recentEmpty.Set(DashLang.T("Belum ada HP lain. HP yang pernah tersambung muncul di sini."));

            setTitle.Set(DashLang.T("Pengaturan"));
            autoTitle.Set(DashLang.T("Mulai bersama Windows"));
            autoSwitch.AccessibleName = DashLang.T("Mulai bersama Windows");
            autoSub.Set(DashLang.T("PC Remote terbuka sendiri setelah kamu masuk ke Windows."));
            restartTitle.Set(DashLang.T("Mulai ulang agent"));
            restartBtn.AccessibleName = DashLang.T("Mulai ulang agent");
            restartBtn.Reserve = DashLang.T("Mulai ulang");
            ShowRestart();
            checkTitle.Set(DashLang.T("Pembaruan"));
            checkBtn.AccessibleName = DashLang.T("Cek pembaruan");
            checkBtn.Reserve = DashLang.T("Mengecek…");
            checkBtn.Text = DashLang.T(checkRunning ? "Mengecek…" : "Cek");
            langTitle.Set(DashLang.T("Bahasa"));
            langTabs.AccessibleName = DashLang.T("Bahasa dashboard");

            keyTitle.Set(DashLang.T("Buat kode pairing baru"));
            keyBtn.Text = DashLang.T("Buat kode baru");
            ShowKeyNote();
        }

        private void ShowUpdateLabel()
        {
            updateBtn.Text = DashLang.T(updateRunning ? "Memperbarui…" : updateLabel);
        }

        private void ShowKeyNote()
        {
            keyDesc.Set(DashLang.T(keyNote ?? KeyText));
            keyDesc.SetColor(keyFailed ? DashTheme.DangerText : DashTheme.Muted);
        }

        // ------------------------------------------------------------ apply

        public void Apply(DashState s)
        {
            if (IsDisposed) return;
            if (Deferred)
            {
                pending = s;
                hasPending = true;
                return;
            }
            if (s == null)
            {
                emptyPolls++;
                connecting.Set(DashLang.T(emptyPolls > StillConnectingAfter ? StillConnectingText : ConnectingText));
                SetShown(connecting, true);
                body.Enabled = false;
                count.Enabled = false;
                Relayout();
                return;
            }
            last = s;
            emptyPolls = 0;
            SetShown(connecting, false);

            headSub.Set(s.Version.Length > 0 ? s.Name + " · " + s.Version : s.Name);
            count.Set(DashLang.T("{0} HP terhubung", s.Phones.Count), s.Phones.Count > 0 ? DashTheme.Green : DashTheme.Dim);
            SetShown(count, true);

            ApplyBanner(s);
            ApplyPair(s);
            ApplyPhones(s);
            ApplyLog(s);
            ApplyRecent(s);
            ApplySettings(s);

            creditUrl = s.CreditUrl;
            credit.Set(DashLang.T(s.CreditText));
            SetShown(credit, s.CreditText.Length > 0);

            SetShown(body, true);
            body.Enabled = true;
            count.Enabled = true;
            Relayout();
        }

        // A menu or confirm is open: keep the rows they belong to alive and
        // apply the newest state once it closes.
        private bool Deferred
        {
            get { return modalOpen || (menu != null && menu.Visible); }
        }

        private void FlushPending()
        {
            if (IsDisposed || Deferred || !hasPending) return;
            DashState s = pending;
            pending = null;
            hasPending = false;
            Apply(s);
        }

        private void ApplyBanner(DashState s)
        {
            BannerKind kind = BannerKind.None;
            if (updateRunning || (updateNote != null && bannerKind == BannerKind.Update)) kind = BannerKind.Update;
            else if (s.UpdateResult != null) kind = s.UpdateResult.Ok ? BannerKind.ResultOk : BannerKind.ResultFailed;
            else if (s.Update != null) kind = BannerKind.Update;

            bannerKind = kind;
            SetShown(banner, kind != BannerKind.None);
            if (kind == BannerKind.ResultOk || kind == BannerKind.ResultFailed)
            {
                bool ok = kind == BannerKind.ResultOk;
                Color tone = ok ? DashTheme.Green : DashTheme.Red;
                banner.SetTone(DashTheme.Blend(tone, DashTheme.Bg, 0.14f));
                bannerTag = s.UpdateResult.Tag;
                bannerTitle.Set(ok
                    ? DashLang.T("PC Remote sudah diperbarui ke {0}", bannerTag)
                    : DashLang.T("Pembaruan ke {0} gagal, jadi versi lama dipakai lagi. Sebabnya ada di update.log di folder PC Remote.", bannerTag));
                bannerTitle.Wrap = true;
                bannerIcon.Set(ok ? DashIcon.Check : DashIcon.Alert, ok ? DashTheme.Green : DashTheme.DangerText);
                SetShown(bannerIcon, true);
                SetShown(bannerSub, false);
                SetShown(bannerLink, false);
                SetShown(updateBtn, false);
            }
            else if (kind == BannerKind.Update)
            {
                banner.SetTone(DashTheme.Card);
                bannerIcon.Set(DashIcon.Download, DashTheme.Text);
                if (s.Update != null && !updateRunning)
                {
                    bannerTag = s.Update.Tag;
                    updateUrl = s.Update.Url;
                    SetShown(updateBtn, s.Update.Size > 0);
                    SetShown(bannerSub, s.Update.Size > 0 || updateNote != null);
                    bannerSub.Set(updateNote != null ? DashLang.T(updateNote) : DashLang.T("Unduh dan pasang otomatis ({0} MB). Pengaturan dan pairing tetap.", DashText.SizeMb(s.Update.Size)));
                }
                bannerTitle.Set(DashLang.T("Versi baru {0} tersedia", bannerTag));
                bannerTitle.Wrap = false;
                SetShown(bannerIcon, true);
                SetShown(bannerLink, updateUrl.Length > 0);
            }
        }

        private void ApplyPair(DashState s)
        {
            codeRaw = s.CodeRaw;
            code.Set(s.Code);
            copyBtn.Enabled = s.CodeRaw.Length > 0;
            statusValue[0].Set(s.Lan ? (s.Ip.Length > 0 ? DashLang.T("Siap · {0}", s.Ip) : DashLang.T("Siap")) : DashLang.T("Belum ada jaringan"));
            statusValue[0].Dot = s.Lan ? DashTheme.Green : DashTheme.Yellow;
            statusValue[1].Set(DashText.InternetText(s.Internet, s.Tunnel));
            statusValue[1].Dot = s.Internet ? DashTheme.Green : DashTheme.Yellow;
            statusValue[2].Set(DashLang.T("{0} monitor", s.Monitors));
            qr.Qr = s.Qr;
        }

        private void ApplyPhones(DashState s)
        {
            StringBuilder key = new StringBuilder();
            foreach (DashPhone p in s.Phones) key.Append(p.Id).Append('\t').Append(p.Name).Append('\n');
            if (key.ToString() != phonesKey)
            {
                phonesKey = key.ToString();
                ClearRows(phoneRows);
                phonesCard.SuspendLayout();
                foreach (DashPhone p in s.Phones) phoneRows.Add(NewRow(phonesCard, p, true));
                phonesCard.ResumeLayout(false);
            }
            for (int i = 0; i < phoneRows.Count; i++) SetMeta(phoneRows[i], s.Phones[i], DashText.OnlineLine(s.Phones[i], s.Now));
            SetShown(phonesEmpty, phoneRows.Count == 0);
            SetShown(phonesEmptyRule, phoneRows.Count == 0);
        }

        private void ApplyRecent(DashState s)
        {
            StringBuilder key = new StringBuilder();
            foreach (DashPhone d in s.Recent) key.Append(d.Id).Append('\t').Append(d.Name).Append('\t').Append(d.Blocked ? '1' : '0').Append('\n');
            if (key.ToString() != recentKey)
            {
                recentKey = key.ToString();
                ClearRows(recentRows);
                logCard.SuspendLayout();
                foreach (DashPhone d in s.Recent) recentRows.Add(NewRow(logCard, d, false));
                logCard.ResumeLayout(false);
            }
            for (int i = 0; i < recentRows.Count; i++) SetMeta(recentRows[i], s.Recent[i], DashText.RecentLine(s.Recent[i], s.Now));
            tabs.SetText(1, DashLang.T("HP sebelumnya ({0})", s.Recent.Count));
        }

        private void SetMeta(Row r, DashPhone p, string line)
        {
            string error;
            bool failed = rowErrors.TryGetValue(p.Id, out error);
            r.Meta.Set(failed ? DashLang.T(error) : DashText.Unbroken(line));
            r.Meta.SetColor(failed ? DashTheme.DangerText : DashTheme.Muted);
        }

        private void ApplyLog(DashState s)
        {
            StringBuilder key = new StringBuilder();
            foreach (DashLog l in s.Log) key.Append(l.Ts).Append('\t').Append(l.Kind).Append('\t').Append(l.Text).Append('\n');
            if (key.ToString() == logKey) return;
            logKey = key.ToString();
            int n = Math.Min(30, s.Log.Count);
            List<LogLine> lines = new List<LogLine>(n);
            for (int i = 0; i < n; i++)
            {
                DashLog l = s.Log[i];
                LogLine line = new LogLine();
                line.Time = l.Ts > 0 ? DashText.Clock(l.Ts) : "";
                line.Text = DashLang.T(l.Text);
                line.Color = l.Kind == "ok" ? DashTheme.Green : l.Kind == "warn" ? DashTheme.Yellow : DashTheme.Text;
                lines.Add(line);
            }
            logView.SetLines(lines);
        }

        private void ApplySettings(DashState s)
        {
            if (!autoBusy)
            {
                autoSwitch.Checked = s.Autostart.On;
                autoSwitch.Enabled = s.Autostart.Available;
            }
            ShowAutoNote(s.Autostart);
            if (restartNote != null && restartNoteClears) restartNote = null;
            ShowRestart();
            if (checkNote != null && checkNoteBase != s.CheckText) checkNote = null;
            checkSub.Set(DashLang.T(checkNote ?? s.CheckText));
            checkBtn.Enabled = s.Version.Length > 0;
        }

        private void ShowAutoNote(DashAuto a)
        {
            if (autoError != null)
            {
                autoNote.Set(DashLang.T(autoError));
                autoNote.SetColor(DashTheme.DangerText);
            }
            else
            {
                autoNote.Set(DashLang.T(a.On ? a.Note : a.Reason));
                autoNote.SetColor(a.Available ? DashTheme.Muted : DashTheme.DangerText);
            }
            SetShown(autoNote, autoNote.Text.Length > 0);
        }

        private void ShowRestart()
        {
            bool supported = last != null && last.RestartSupported;
            restartSub.Set(DashLang.T(restartRunning ? RestartRunning : restartNote ?? (supported ? RestartText : RestartUnsupported)));
            restartBtn.Text = DashLang.T(restartRunning ? "Memulai…" : "Mulai ulang");
            if (!restartRunning) restartBtn.Enabled = supported;
        }

        // ------------------------------------------------------------- rows

        private sealed class Row
        {
            public Control Rule;
            public PhoneIcon Icon;
            public Txt Name, Meta;
            public DashButton B1, B2;

            public Control[] All
            {
                get { return new Control[] { Rule, Icon, Name, Meta, B1, B2 }; }
            }
        }

        private void ClearRows(List<Row> rows)
        {
            foreach (Row r in rows)
            {
                foreach (Control c in r.All)
                {
                    if (c == null) continue;
                    hidden.Remove(c);
                    if (c.Parent != null) c.Parent.Controls.Remove(c);
                    c.Dispose();
                }
            }
            rows.Clear();
        }

        // Control.Visible reads false while the window is not shown (and in
        // the off-screen harness), so layout keeps its own record.
        private readonly HashSet<Control> hidden = new HashSet<Control>();

        private void SetShown(Control c, bool visible)
        {
            if (visible) hidden.Remove(c);
            else hidden.Add(c);
            c.Visible = visible;
        }

        private bool Shown(Control c)
        {
            return !hidden.Contains(c);
        }

        private Row NewRow(Control card, DashPhone p, bool online)
        {
            string id = p.Id, name = p.Name;
            Row r = new Row();
            r.Rule = AddRule(card);
            r.Icon = new PhoneIcon(scale, online);
            card.Controls.Add(r.Icon);
            r.Name = AddTxt(card, fBody, DashTheme.Text, name);
            r.Name.Wrap = true;
            r.Meta = AddTxt(card, fSmall, DashTheme.Muted, "");
            r.Meta.Wrap = true;
            if (online)
            {
                DashButton kick = new DashButton(scale, DashLang.T("Putuskan"), DashButtonKind.Normal);
                kick.AccessibleName = DashLang.T("Putuskan {0}", name);
                kick.Click += delegate { Device("kick", id, kick); };
                DashButton more = new DashButton(scale, "", DashButtonKind.Normal);
                more.Icon = DashIcon.More;
                more.AutoWidth = false;
                more.Width = Px(36);
                more.AccessibleName = DashLang.T("Aksi lain untuk {0}", name);
                more.Click += delegate { ShowMenu(more, id, name); };
                r.B1 = kick;
                r.B2 = more;
            }
            else
            {
                r.Meta.Badge = p.Blocked ? DashLang.T("Diblokir") : "";
                DashButton b1;
                if (p.Blocked)
                {
                    b1 = new DashButton(scale, DashLang.T("Buka blokir"), DashButtonKind.Normal);
                    b1.AccessibleName = DashLang.T("Buka blokir {0}", name);
                    b1.Click += delegate { Device("unblock", id, b1); };
                }
                else
                {
                    b1 = new DashButton(scale, DashLang.T("Blokir"), DashButtonKind.Quiet);
                    b1.AccessibleName = DashLang.T("Blokir {0}", name);
                    b1.Click += delegate { Block(id, name); };
                }
                bool blocked = p.Blocked;
                DashButton forget = new DashButton(scale, DashLang.T("Hapus"), DashButtonKind.Normal);
                forget.AccessibleName = DashLang.T("Hapus {0} dari daftar", name);
                forget.Click += delegate { Forget(id, name, blocked); };
                r.B1 = b1;
                r.B2 = forget;
            }
            card.Controls.Add(r.B1);
            card.Controls.Add(r.B2);
            return r;
        }

        // ----------------------------------------------------------- layout

        private int Px(int v)
        {
            return (int)Math.Round(v * scale);
        }

        protected override void OnClientSizeChanged(EventArgs e)
        {
            base.OnClientSizeChanged(e);
            Relayout();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Native.DarkScrollbars(Handle);
        }

        // Page Up/Down and Ctrl+Home/End scroll the page; Tab already brings a
        // focused control into view.
        protected override bool ProcessDialogKey(Keys key)
        {
            int y = -AutoScrollPosition.Y;
            int view = Math.Max(Px(80), ClientSize.Height - Px(60));
            if (key == Keys.PageDown) y += view;
            else if (key == Keys.PageUp) y -= view;
            else if (key == (Keys.Control | Keys.Home)) y = 0;
            else if (key == (Keys.Control | Keys.End)) y = page.Height;
            else return base.ProcessDialogKey(key);
            AutoScrollPosition = new Point(0, Math.Max(0, y));
            return true;
        }

        // Page width = the control width, minus the scroll bar when the page
        // is taller than the control, so a horizontal bar never appears.
        private void Relayout()
        {
            if (laying || IsDisposed) return;
            laying = true;
            try
            {
                int full = Math.Max(Px(320), Width);
                int bar = SystemInformation.VerticalScrollBarWidth;
                bool needBar = page.Height > Height;
                int w = needBar ? full - bar : full;
                int h = LayoutPage(w);
                if ((h > Height) != needBar)
                {
                    w = h > Height ? full - bar : full;
                    h = LayoutPage(w);
                }
                page.Size = new Size(w, h);
                // The scroll range from the page size, not from the children
                // (those count only while the window is visible).
                if (AutoScrollMinSize.Height != h) AutoScrollMinSize = new Size(0, h);
            }
            finally
            {
                laying = false;
            }
        }

        private int LayoutPage(int w)
        {
            int side = Px(24);
            int cw = Math.Min(w - 2 * side, Px(DashLayout.MaxContent));
            int x0 = (w - cw) / 2;
            int y = Px(32);

            int badgeW = Shown(count) ? count.PreferredWidth : 0, badgeH = Px(28);
            int titleH = LineH(fHead) + Px(4);
            head.SetBounds(x0, y, Math.Max(0, cw - badgeW - Px(16)), titleH);
            if (Shown(count)) count.SetBounds(x0 + cw - badgeW, y + (titleH - badgeH) / 2, badgeW, badgeH);
            y += titleH + Px(2);
            int subH = LineH(fSmall);
            headSub.SetBounds(x0, y, cw, subH);
            y += subH + Px(24);

            if (Shown(connecting))
            {
                int ch = connecting.Measure(cw);
                connecting.SetBounds(x0, y, cw, ch);
                y += ch + Px(16);
            }

            if (!Shown(body))
            {
                body.SetBounds(0, y, w, 0);
                return y + Px(32);
            }

            body.SuspendLayout();
            int by = 0;
            if (Shown(banner))
            {
                int bh = LayoutBanner(cw);
                banner.SetBounds(x0, by, cw, bh);
                by += bh + Px(24);
            }

            int ph = LayoutPair(cw);
            pairCard.SetBounds(x0, by, cw, ph);
            by += ph + Px(24);

            int gap = Px(24);
            if (DashLayout.TwoColumns(cw, scale))
            {
                int rw = Px(340);
                int lw = cw - rw - gap;
                int ly = by, ry = by;
                ly = Place(phonesCard, x0, ly, lw, LayoutPhones(lw)) + gap;
                ly = Place(logCard, x0, ly, lw, LayoutLogCard(lw)) + gap;
                ry = Place(setCard, x0 + lw + gap, ry, rw, LayoutSettings(rw)) + gap;
                ry = Place(keyCard, x0 + lw + gap, ry, rw, LayoutKey(rw)) + gap;
                by = Math.Max(ly, ry);
            }
            else
            {
                by = Place(phonesCard, x0, by, cw, LayoutPhones(cw)) + gap;
                by = Place(logCard, x0, by, cw, LayoutLogCard(cw)) + gap;
                by = Place(setCard, x0, by, cw, LayoutSettings(cw)) + gap;
                by = Place(keyCard, x0, by, cw, LayoutKey(cw)) + gap;
            }

            if (Shown(credit))
            {
                int lw = Math.Min(cw, credit.PreferredWidth);
                int lh = credit.PreferredHeight;
                by += Px(4);
                credit.SetBounds(x0 + (cw - lw) / 2, by, lw, lh);
                by += lh;
            }
            body.SetBounds(0, y, w, by);
            body.ResumeLayout(false);
            return y + by + Px(32);
        }

        private static int Place(Control c, int x, int y, int w, int h)
        {
            c.SetBounds(x, y, w, h);
            return y + h;
        }

        private int LineH(Font f)
        {
            return Txt.LineHeight(f);
        }

        private int LayoutBanner(int bw)
        {
            int padX = Px(20), padY = Px(16);
            if (bannerKind != BannerKind.Update)
            {
                int rx = padX + Px(20) + Px(12);
                int tw = bw - rx - padX;
                int th = bannerTitle.Measure(tw);
                bannerIcon.SetBounds(padX, padY + (LineH(fBody) - Px(20)) / 2, Px(20), Px(20));
                bannerTitle.SetBounds(rx, padY, tw, th);
                return th + 2 * padY;
            }
            int icon = Px(20);
            int tx = padX + icon + Px(12);
            int actW = 0;
            if (Shown(bannerLink)) actW += bannerLink.PreferredWidth;
            if (Shown(updateBtn)) actW += (actW > 0 ? Px(16) : 0) + updateBtn.Width;
            int textW = bw - tx - padX - (actW > 0 ? Px(24) + actW : 0);
            bool stacked = actW > 0 && textW < Px(240);
            if (stacked) textW = bw - tx - padX;

            int t1 = LineH(fBody);
            int t2 = Shown(bannerSub) ? bannerSub.Measure(textW) : 0;
            int textH = t1 + (t2 > 0 ? Px(2) + t2 : 0);
            int btnH = Shown(updateBtn) ? updateBtn.Height : bannerLink.PreferredHeight;
            int h, ty, ay;
            if (!stacked)
            {
                h = Math.Max(textH, actW > 0 ? btnH : 0) + 2 * padY;
                ty = (h - textH) / 2;
                ay = (h - btnH) / 2;
            }
            else
            {
                ty = padY;
                ay = padY + textH + Px(12);
                h = ay + btnH + padY;
            }
            bannerIcon.SetBounds(padX, ty + (textH - icon) / 2, icon, icon);
            bannerTitle.SetBounds(tx, ty, textW, t1);
            if (t2 > 0) bannerSub.SetBounds(tx, ty + t1 + Px(2), textW, t2);

            int ax = stacked ? tx : bw - padX - actW;
            if (Shown(bannerLink))
            {
                bannerLink.SetBounds(ax, ay + (btnH - bannerLink.PreferredHeight) / 2, bannerLink.PreferredWidth, bannerLink.PreferredHeight);
                ax += bannerLink.PreferredWidth + Px(16);
            }
            if (Shown(updateBtn)) updateBtn.Location = new Point(ax, ay);
            return h;
        }

        private int LayoutPair(int cw)
        {
            int p = Px(24);
            int inner = cw - 2 * p;
            int y = p;
            int th = LineH(fTitle);
            pairTitle.SetBounds(p, y, inner, th);
            y += th + Px(6);
            int dh = pairDesc.Measure(inner);
            pairDesc.SetBounds(p, y, inner, dh);
            y += dh + Px(28);

            int qrW = qr.Width;
            int codeW = code.PreferredWidth;
            int codeRowW = codeW + Px(16) + copyBtn.Width;
            int colMin = 0;
            for (int i = 0; i < 3; i++) colMin = Math.Max(colMin, StatusWidth(i));
            int sideW = inner - qrW - Px(32);
            bool side = sideW >= Math.Max(codeRowW, colMin);
            int leftW = side ? sideW : inner;

            // Left block height first, then place it.
            int labelH = LineH(fSmall);
            int codeH = Math.Max(LineH(fCode), copyBtn.Height);
            int sh = StatusRows(leftW, 0, 0, false);
            int leftH = labelH + Px(4) + codeH + Px(20) + DashTheme.BorderPx(scale) + Px(20) + sh;
            int blockH = side ? Math.Max(leftH, qrW) : leftH;
            int ly = y + (blockH - leftH) / 2;

            codeLabel.SetBounds(p, ly, leftW, labelH);
            ly += labelH + Px(4);
            int cH = LineH(fCode);
            code.SetBounds(p, ly + (codeH - cH) / 2, Math.Min(codeW, leftW), cH);
            Point bl = new Point(p + Math.Min(codeW, leftW) + Px(16), ly + (codeH - copyBtn.Height) / 2);
            if (bl.X + copyBtn.Width > p + leftW) bl = new Point(p, ly + codeH + Px(8));
            copyBtn.Location = bl;
            ly += Math.Max(codeH, bl.Y + copyBtn.Height - ly);
            ly += Px(20);
            int rh = DashTheme.BorderPx(scale);
            pairRule.SetBounds(p, ly, leftW, rh);
            ly += rh + Px(20);
            ly = StatusRows(leftW, p, ly, true);

            if (side)
            {
                qr.Location = new Point(p + inner - qrW, y + (blockH - qrW) / 2);
                y += Math.Max(blockH, ly - y);
            }
            else
            {
                y = ly + Px(24);
                qr.Location = new Point(p + (inner - qrW) / 2, y);
                y += qrW;
            }
            return y + p;
        }

        private int StatusWidth(int i)
        {
            return Math.Max(statusLabel[i].PreferredWidth, statusValue[i].PreferredWidth);
        }

        // Three label/value columns flowing left to right, wrapping when the
        // next one does not fit. Returns the bottom (or the height when !place).
        private int StatusRows(int width, int x0, int y0, bool place)
        {
            int lh = LineH(fSmall), vh = LineH(fBody);
            int colH = lh + Px(6) + vh;
            int x = 0, y = 0;
            for (int i = 0; i < 3; i++)
            {
                int cw = StatusWidth(i);
                if (x > 0 && x + cw > width)
                {
                    x = 0;
                    y += colH + Px(16);
                }
                if (place)
                {
                    int w = Math.Min(cw, width);
                    statusLabel[i].SetBounds(x0 + x, y0 + y, w, lh);
                    statusValue[i].SetBounds(x0 + x, y0 + y + lh + Px(6), w, vh);
                }
                x += cw + Px(40);
            }
            return y0 + y + colH;
        }

        private int CardHeader(Txt title, Txt desc, int w)
        {
            int p = Px(24);
            int th = LineH(fTitle);
            title.SetBounds(p, p, w - 2 * p, th);
            int y = p + th;
            if (desc != null)
            {
                y += Px(6);
                int dh = desc.Measure(w - 2 * p);
                desc.SetBounds(p, y, w - 2 * p, dh);
                y += dh;
            }
            return y + Px(20);
        }

        private int LayoutPhones(int w)
        {
            int y = CardHeader(phonesTitle, phonesDesc, w);
            if (phoneRows.Count == 0) return EmptyRow(phonesEmptyRule, phonesEmpty, w, y);
            foreach (Row r in phoneRows) y = LayoutRow(r, w, y);
            return y;
        }

        private int EmptyRow(Control rule, Txt text, int w, int y)
        {
            int b = DashTheme.BorderPx(scale), p = Px(24);
            rule.SetBounds(b, y, w - 2 * b, b);
            y += b + Px(18);
            int h = text.Measure(w - 2 * p);
            text.SetBounds(p, y, w - 2 * p, h);
            return y + h + Px(20);
        }

        // Divider, then icon | name over meta | buttons; returns the bottom.
        private int LayoutRow(Row r, int w, int y)
        {
            int b = DashTheme.BorderPx(scale), p = Px(24);
            r.Rule.SetBounds(b, y, w - 2 * b, b);
            y += b + Px(16);
            int icon = Px(36);
            // Name and details wrap instead of ending in "…". On a very narrow
            // window the buttons move under the text.
            int tx = p + icon + Px(12);
            int acts = r.B1.Width + Px(8) + r.B2.Width;
            int tw = w - p - acts - Px(16) - tx;
            bool stacked = tw < Px(150);
            if (stacked) tw = w - p - tx;
            int nh = r.Name.Measure(tw), mh = r.Meta.Measure(tw);
            int textH = nh + Px(2) + mh;
            int h = stacked ? textH + Px(12) + r.B1.Height : Math.Max(icon, Math.Max(textH, r.B1.Height));
            int ty = stacked ? y : y + (h - textH) / 2;
            int by = stacked ? y + textH + Px(12) : y + (h - r.B1.Height) / 2;
            int bx = stacked ? tx : w - p - acts;
            r.Icon.SetBounds(p, stacked ? y : y + (h - icon) / 2, icon, icon);
            r.B1.Location = new Point(bx, by);
            r.B2.Location = new Point(bx + r.B1.Width + Px(8), by);
            r.Name.SetBounds(tx, ty, tw, nh);
            r.Meta.SetBounds(tx, ty + nh + Px(2), tw, mh);
            return y + h + Px(16);
        }

        private int LayoutLogCard(int w)
        {
            int p = Px(24), inner = w - 2 * p;
            tabs.Location = new Point(p, p);
            int y = p + tabs.Height + Px(16);
            bool log = tabs.Selected == 0;
            SetShown(logScroll, log);
            foreach (Row r in recentRows) SetRowVisible(r, !log);
            SetShown(recentEmpty, !log && recentRows.Count == 0);
            SetShown(recentEmptyRule, Shown(recentEmpty));
            if (log)
            {
                int maxH = Px(240);
                int full = logView.Measure(inner);
                int vw = inner;
                if (full > maxH)
                {
                    vw = inner - SystemInformation.VerticalScrollBarWidth;
                    full = logView.Measure(vw);
                }
                int h = Math.Min(full, maxH);
                logScroll.TabStop = full > maxH;
                logScroll.SetBounds(p, y, inner, h);
                logView.Size = new Size(vw, full);
                return y + h + p - Px(4);
            }
            y += Px(4);
            if (recentRows.Count == 0) return EmptyRow(recentEmptyRule, recentEmpty, w, y);
            foreach (Row r in recentRows) y = LayoutRow(r, w, y);
            return y;
        }

        private void SetRowVisible(Row r, bool v)
        {
            foreach (Control c in r.All) SetShown(c, v);
        }

        private int LayoutSettings(int w)
        {
            int y = CardHeader(setTitle, null, w);
            y = SettingRow(0, w, y, autoTitle, autoSub, Shown(autoNote) ? autoNote : null, autoSwitch);
            y = SettingRow(1, w, y, restartTitle, restartSub, null, restartBtn);
            y = SettingRow(2, w, y, checkTitle, checkSub, null, checkBtn);
            return SettingRow(3, w, y, langTitle, null, null, langTabs);
        }

        private int SettingRow(int i, int w, int y, Txt title, Txt sub, Txt extra, Control right)
        {
            int b = DashTheme.BorderPx(scale), p = Px(24);
            setRules[i].SetBounds(b, y, w - 2 * b, b);
            y += b + Px(16);
            int tw = Math.Max(Px(80), w - 2 * p - right.Width - Px(16));
            int th = LineH(fBody);
            int sh = sub != null ? Px(3) + sub.Measure(tw) : 0;
            int eh = extra != null ? extra.Measure(tw) : 0;
            int textH = th + sh + (eh > 0 ? Px(4) + eh : 0);
            int h = Math.Max(textH, right.Height);
            int ty = y + (h - textH) / 2;
            title.SetBounds(p, ty, tw, th);
            if (sub != null) sub.SetBounds(p, ty + th + Px(3), tw, sh - Px(3));
            if (extra != null) extra.SetBounds(p, ty + th + sh + Px(4), tw, eh);
            right.Location = new Point(w - p - right.Width, y + ((sub != null ? Math.Min(h, th + sh) : h) - right.Height) / 2);
            if (right.Top < y) right.Top = y;
            return y + h + Px(18);
        }

        private int LayoutKey(int w)
        {
            int y = CardHeader(keyTitle, keyDesc, w) - Px(4);
            keyBtn.Location = new Point(Px(24), y);
            return y + keyBtn.Height + Px(24);
        }

        // ---------------------------------------------------------- actions

        private void Copy()
        {
            if (codeRaw.Length == 0) return;
            try
            {
                Clipboard.SetText(codeRaw);
            }
            catch
            {
                // Another program holds the clipboard; it usually lets go at once.
                copyTimer.Stop();
                copyBtn.Change(DashLang.T("Coba lagi"), DashIcon.Alert, DashButtonKind.Normal);
                DashSpeech.Say(this, DashLang.T("Kode belum tersalin. Coba lagi."));
                copyTimer.Start();
                return;
            }
            // Same button, so keyboard focus stays on it (like the HTML).
            copyTimer.Stop();
            copyBtn.Change(DashLang.T("Tersalin"), DashIcon.Check, DashButtonKind.Success);
            DashSpeech.Say(this, DashLang.T("Kode pairing tersalin"));
            copyTimer.Start();
        }

        private void Device(string action, string id, DashButton b)
        {
            if (client == null) return;
            if (b != null) b.Busy = true;
            rowErrors.Remove(id);
            client.Post(this, "/api/device/" + action, Json("id", id), delegate(IDictionary<string, object> r)
            {
                if (b != null && !b.IsDisposed) b.Busy = false;
                if (r == null || IsFalse(r))
                {
                    rowErrors[id] = FailedText(action) + (r == null ? " Agent tidak menjawab, coba lagi." : " Sebab: " + ErrorText(r) + ". Coba lagi.");
                    DashSpeech.Say(this, DashLang.T(rowErrors[id]));
                    if (last != null) Apply(last);
                }
                client.RefreshNow();
            });
        }

        private static string FailedText(string action)
        {
            if (action == "kick") return "Belum terputus.";
            if (action == "block") return "Belum diblokir.";
            if (action == "unblock") return "Blokir belum dibuka.";
            return "Belum dihapus.";
        }

        private void Block(string id, string name)
        {
            if (client == null) return;
            if (!Ask(DashLang.T("Blokir {0}?", name), DashLang.T("HP ini terputus dan tidak bisa tersambung lagi sampai blokirnya dibuka."), DashLang.T("Blokir HP"), true)) return;
            Device("block", id, null);
        }

        // The agent forgets the block together with the phone.
        private void Forget(string id, string name, bool blocked)
        {
            if (client == null) return;
            string text = blocked
                ? DashLang.T("Blokirnya ikut terhapus, jadi HP ini bisa tersambung lagi dengan kode pairing.")
                : DashLang.T("HP ini muncul lagi di daftar kalau nanti tersambung.");
            if (!Ask(DashLang.T("Hapus {0} dari daftar?", name), text, DashLang.T("Hapus HP"), true)) return;
            Device("forget", id, null);
        }

        private void ShowMenu(DashButton anchor, string id, string name)
        {
            if (client == null || anchor.IsDisposed) return;
            if (menu == null)
            {
                menu = new DashMenu(scale);
                menu.Closed += delegate { Later(FlushPending); };
            }
            while (menu.Items.Count > 0)
            {
                ToolStripItem it = menu.Items[0];
                menu.Items.RemoveAt(0);
                it.Dispose();
            }
            menu.Add(DashLang.T("Blokir"), true, delegate { Block(id, name); });
            menu.ShowBelow(anchor);
        }

        private bool Ask(string title, string text, string action, bool danger)
        {
            modalOpen = true;
            try
            {
                IWin32Window owner = FindForm();
                return DashConfirm.Ask(owner ?? this, scale, title, text, action, danger);
            }
            finally
            {
                modalOpen = false;
                Later(FlushPending);
            }
        }

        private void Later(MethodInvoker action)
        {
            try
            {
                if (!IsDisposed && IsHandleCreated) BeginInvoke(action);
            }
            catch
            {
            }
        }

        private void ToggleAutostart()
        {
            bool want = autoSwitch.Checked;
            if (client == null)
            {
                autoSwitch.Checked = !want;
                return;
            }
            autoBusy = true;
            autoSwitch.Busy = true;
            autoError = null;
            if (last != null) ShowAutoNote(last.Autostart);
            Relayout();
            client.Post(this, "/api/autostart", Json("on", want), delegate(IDictionary<string, object> r)
            {
                autoBusy = false;
                DashAuto a = new DashAuto();
                a.Available = true;
                a.On = !want;
                if (r == null)
                {
                    autoError = NoAgentText;
                }
                else
                {
                    if (!IsOk(r)) autoError = "Belum berubah, coba lagi. Sebab: " + ErrorText(r);
                    IDictionary<string, object> o = Get(r, "autostart") as IDictionary<string, object>;
                    if (o != null)
                    {
                        a.Available = Get(o, "available") is bool && (bool)Get(o, "available");
                        a.On = Get(o, "on") is bool && (bool)Get(o, "on");
                        a.Reason = Str(o, "reason");
                        a.Note = Str(o, "note");
                    }
                    else if (IsOk(r))
                    {
                        a.On = want;
                    }
                }
                autoSwitch.Busy = false;
                autoSwitch.Checked = a.On;
                autoSwitch.Enabled = a.Available;
                ShowAutoNote(a);
                Relayout();
                client.RefreshNow();
            });
        }

        private void StartRestart()
        {
            if (client == null || restartRunning) return;
            restartRunning = true;
            restartNote = null;
            restartBtn.Busy = true;
            ShowRestart();
            Relayout();
            client.Post(this, "/api/restart", "{}", delegate(IDictionary<string, object> r)
            {
                if (r == null) EndRestart(RestartNoAgent, false);
                else if (IsFalse(r)) EndRestart("Belum dimulai ulang, coba lagi. Sebab: " + ErrorText(r), false);
                else
                {
                    restartTicks = 0;
                    restartWasDown = false;
                    restartProbe = false;
                    restartTimer.Start();
                }
            });
        }

        private void RestartTick()
        {
            if (!restartRunning) return;
            restartTicks++;
            if (!restartProbe)
            {
                restartProbe = true;
                client.Get(this, "/health", delegate(IDictionary<string, object> h)
                {
                    restartProbe = false;
                    if (!restartRunning) return;
                    if (h == null) restartWasDown = true;
                    else if (IsOk(h) && (restartWasDown || restartTicks > 6))
                    {
                        EndRestart(null, false);
                        client.RefreshNow();
                    }
                });
            }
            if (restartRunning && restartTicks > RestartGiveUpTicks) EndRestart(RestartGaveUp, true);
        }

        private void EndRestart(string note, bool clearsOnData)
        {
            restartTimer.Stop();
            restartRunning = false;
            restartNote = note;
            restartNoteClears = clearsOnData;
            restartBtn.Busy = false;
            ShowRestart();
            Relayout();
        }

        private void StartCheck()
        {
            if (client == null || checkRunning) return;
            checkRunning = true;
            checkBtn.Text = DashLang.T("Mengecek…");
            checkBtn.Busy = true;
            Relayout();
            client.Post(this, "/api/update/check", "{}", delegate(IDictionary<string, object> r)
            {
                checkRunning = false;
                checkBtn.Busy = false;
                checkBtn.Text = DashLang.T("Cek");
                string note;
                if (r == null) note = NoAgentText;
                else
                {
                    string t = Str(r, "text");
                    note = t.Length > 0 ? t : "Belum bisa mengecek. Periksa internet PC, lalu coba lagi.";
                    if (Get(r, "update") != null) client.RefreshNow();
                }
                checkNote = note;
                checkNoteBase = last != null ? last.CheckText : "";
                checkSub.Set(DashLang.T(note));
                Relayout();
            });
        }

        private void StartUpdate()
        {
            if (client == null || updateRunning) return;
            string tag = bannerTag;
            if (!Ask(DashLang.T("Perbarui PC Remote ke {0}?", tag), DashLang.T("HP akan terputus sebentar, lalu tersambung lagi otomatis."), DashLang.T("Perbarui sekarang"), false)) return;
            if (updateRunning) return;
            updateRunning = true;
            ShowUpdateLabel();
            updateBtn.Busy = true;
            Relayout();
            client.Post(this, "/api/update", "{}", delegate(IDictionary<string, object> r)
            {
                if (r == null) EndUpdate(NoAgentText, "Perbarui sekarang");
                else if (IsFalse(r)) EndUpdate("Belum diperbarui, coba lagi. Sebab: " + ErrorText(r), "Perbarui sekarang");
                else
                {
                    updateTicks = 0;
                    updateWasDown = false;
                    updateProbe = false;
                    updateTimer.Start();
                }
            });
        }

        private void UpdateTick()
        {
            if (!updateRunning) return;
            updateTicks++;
            if (!updateProbe)
            {
                updateProbe = true;
                if (!updateWasDown)
                {
                    client.Get(this, "/api/update/status", delegate(IDictionary<string, object> j)
                    {
                        updateProbe = false;
                        if (!updateRunning) return;
                        if (j == null)
                        {
                            updateWasDown = true;
                            SetUpdateNote(UpdateInstalling);
                            return;
                        }
                        string t = Str(j, "text");
                        if (t.Length > 0) SetUpdateNote(t);
                        if (Str(j, "phase") == "error") EndUpdate(updateNote, "Coba lagi");
                    });
                }
                else
                {
                    client.Get(this, "/health", delegate(IDictionary<string, object> h)
                    {
                        updateProbe = false;
                        if (!updateRunning || h == null || !IsOk(h)) return;
                        EndUpdate(null, "Perbarui sekarang");
                        client.RefreshNow();
                    });
                }
            }
            if (updateRunning && updateTicks > UpdateGiveUpTicks) EndUpdate(UpdateGaveUp, "Perbarui sekarang");
        }

        private void SetUpdateNote(string text)
        {
            updateNote = text;
            SetShown(bannerSub, true);
            bannerSub.Set(DashLang.T(text));
            Relayout();
        }

        private void EndUpdate(string note, string label)
        {
            updateTimer.Stop();
            updateRunning = false;
            updateBtn.Busy = false;
            updateLabel = label;
            ShowUpdateLabel();
            updateNote = note;
            if (note != null) SetUpdateNote(note);
            else if (last != null) ApplyBanner(last);
            Relayout();
        }

        private void Revoke()
        {
            if (client == null || keyBusy) return;
            if (!Ask(DashLang.T("Buat kode pairing baru?"), DashLang.T("Kode lama langsung tidak berlaku. Semua HP terputus dan harus dipasangkan lagi dengan kode baru."), DashLang.T("Buat kode baru"), true)) return;
            keyBusy = keyBtn.Busy = true;
            client.Post(this, "/revoke", "{}", delegate(IDictionary<string, object> r)
            {
                keyBusy = keyBtn.Busy = false;
                keyFailed = r == null || IsFalse(r);
                keyNote = keyFailed ? KeyFailed + (r == null ? "agent tidak menjawab" : ErrorText(r)) : KeyDone;
                ShowKeyNote();
                DashSpeech.Say(this, DashLang.T(keyNote));
                Relayout();
                client.RefreshNow();
            });
        }

        private static void OpenUrl(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            if (!url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) return;
            try
            {
                Process.Start("explorer.exe", "\"" + url.Replace("\"", "") + "\"");
            }
            catch
            {
            }
        }

        private static string Json(string key, object value)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d[key] = value;
            return new JavaScriptSerializer().Serialize(d);
        }

        private static object Get(IDictionary<string, object> d, string key)
        {
            object v;
            return d != null && d.TryGetValue(key, out v) ? v : null;
        }

        private static string Str(IDictionary<string, object> d, string key)
        {
            object v = Get(d, key);
            return v == null ? "" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture);
        }

        private static bool IsOk(IDictionary<string, object> r)
        {
            object v = Get(r, "ok");
            return v is bool && (bool)v;
        }

        private static bool IsFalse(IDictionary<string, object> r)
        {
            object v = Get(r, "ok");
            return v is bool && !(bool)v;
        }

        private static string ErrorText(IDictionary<string, object> r)
        {
            string e = Str(r, "error");
            return e.Length > 0 ? e : "tidak diketahui";
        }

        // ---------------------------------------------------------- helpers

        private Txt AddTxt(Control parent, Font font, Color color, string text)
        {
            Txt t = new Txt(scale, font, color);
            t.Set(text);
            parent.Controls.Add(t);
            return t;
        }

        private DashCard AddCard()
        {
            DashCard c = new DashCard(scale);
            body.Controls.Add(c);
            return c;
        }

        private Control AddRule(Control parent)
        {
            Control r = new Control();
            r.BackColor = DashTheme.Line;
            r.TabStop = false;
            parent.Controls.Add(r);
            return r;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                DashLang.Changed -= OnLanguage;
                copyTimer.Dispose();
                restartTimer.Dispose();
                updateTimer.Dispose();
                if (menu != null)
                {
                    menu.Dispose();
                    menu = null;
                }
            }
            base.Dispose(disposing);
        }

        // ======================================================== controls

        // Painted text: one line with end ellipsis, or word-wrapped. Optional
        // status dot or red badge ("Diblokir") before the text. Greyed when
        // disabled (e.g. through `body` while the agent is away). Swap = a new
        // text swaps in instead of just appearing; Pulse = the dot breathes,
        // for something that is still being tried.
        private sealed class Txt : DashPainted
        {
            private const TextFormatFlags WrapFlags = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            private Color color;
            private Color dot = Color.Empty;
            private string badge = "", shownText = "", oldText = "";
            private readonly DashTween swapT;
            private long pulseFrom;
            public bool Wrap, Swap, Pulse;

            public Txt(float scale, Font font, Color color) : base(scale)
            {
                swapT = NewTween(1);
                AccessibleRole = AccessibleRole.StaticText;
                this.color = color;
                Font = font;
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            private static readonly Dictionary<Font, int> lineHeights = new Dictionary<Font, int>();

            // DashTheme caches its fonts, so one entry per font for the process.
            public static int LineHeight(Font f)
            {
                int h;
                if (lineHeights.TryGetValue(f, out h)) return h;
                h = DashPaint.Measure("Ag", f, int.MaxValue,
                    TextFormatFlags.SingleLine | TextFormatFlags.NoPadding).Height;
                lineHeights[f] = h;
                return h;
            }

            public void Set(string text)
            {
                text = text ?? "";
                if (Text != text) Text = text;
            }

            public void SetColor(Color c)
            {
                if (c.ToArgb() == color.ToArgb()) return;
                color = c;
                Invalidate();
            }

            public Color Dot
            {
                get { return dot; }
                set
                {
                    if (value.ToArgb() == dot.ToArgb() && value.IsEmpty == dot.IsEmpty) return;
                    dot = value;
                    Invalidate();
                }
            }

            public string Badge
            {
                get { return badge; }
                set
                {
                    value = value ?? "";
                    if (value == badge) return;
                    badge = value;
                    Invalidate();
                }
            }

            private int Lead
            {
                get
                {
                    int x = 0;
                    if (!dot.IsEmpty) x += Px(8) + Px(8);
                    if (badge.Length > 0) x += BadgeWidth + Px(8);
                    return x;
                }
            }

            private Font BadgeFont
            {
                get { return DashTheme.Ui(9.75f * scale, false); }
            }

            private int BadgeWidth
            {
                get { return DashPaint.TextWidth(badge, BadgeFont) + Px(16); }
            }

            public int PreferredWidth
            {
                get { return Lead + DashPaint.TextWidth(Text, Font); }
            }

            public int Measure(int width)
            {
                if (!Wrap || Text.Length == 0) return LineHeight(Font);
                int w = Math.Max(1, width - Lead);
                return BadgeDrop + DashPaint.Measure(Text, Font, w, WrapFlags).Height;
            }

            // The badge is taller than a text line: the text starts this much
            // lower, so its first line sits in the middle of the badge.
            private int BadgeDrop
            {
                get { return badge.Length > 0 && Wrap ? Math.Max(0, (Px(20) - LineHeight(Font)) / 2) : 0; }
            }

            protected override void OnTextChanged(EventArgs e)
            {
                base.OnTextChanged(e);
                oldText = shownText;
                shownText = Text;
                if (Swap && oldText.Length > 0)
                {
                    swapT.Jump(0);
                    Go(swapT, 1, DashMotion.SwapMs, false);
                }
                Invalidate();
            }

            protected override void OnVisibleChanged(EventArgs e)
            {
                base.OnVisibleChanged(e);
                if (!Pulse || !Visible) return;
                pulseFrom = DashMotion.Clock();
                DashMotion.Run(this);
            }

            public override bool StepMotion(long now)
            {
                bool more = base.StepMotion(now);
                return more || (Pulse && Visible && !IsDisposed && !DashMotion.Reduced);
            }

            protected override void Draw(Graphics g)
            {
                bool dimmed = !Enabled;
                int x = 0;
                int lh = Math.Min(Height, LineHeight(Font));
                if (!dot.IsEmpty)
                {
                    int d = Px(8);
                    float on = Pulse && !DashMotion.Reduced ? DashMotion.Pulse(Math.Max(0, DashMotion.Clock() - pulseFrom)) : 1f;
                    DashDot.Draw(g, x, (lh - d) / 2f, d, DashTheme.Mix(BackColor, Dim(dot, dimmed), on));
                    x += d + Px(8);
                }
                if (badge.Length > 0)
                {
                    int bw = BadgeWidth, bh = Math.Min(Height, Px(20));
                    Rectangle br = new Rectangle(x, Wrap ? 0 : (Height - bh) / 2, bw, bh);
                    Color fill = Dim(DashTheme.Blend(DashTheme.Red, BackColor, 0.14f), dimmed);
                    DashPaint.Box(g, br, Px(6), fill, fill, 0);
                    TextRenderer.DrawText(g, badge, BadgeFont, br, Dim(DashTheme.DangerText, dimmed), DashPaint.OneLine | TextFormatFlags.HorizontalCenter);
                    x += bw + Px(8);
                }
                Rectangle r = new Rectangle(x, BadgeDrop, Math.Max(0, Width - x), Height - BadgeDrop);
                DashPaint.SwapText(g, oldText, Text, swapT.Value, Font, r, Dim(color, dimmed), BackColor, Wrap ? WrapFlags : DashPaint.OneLine, scale);
            }
        }

        // Text link ("Catatan rilis", credit): focusable, Enter/Space/click.
        private sealed class LinkText : DashPressable
        {
            private readonly Color baseColor;

            public LinkText(float scale, string text, Font font, Color color) : base(scale)
            {
                baseColor = color;
                Font = font;
                Text = text;
                AccessibleRole = AccessibleRole.Link;
            }

            public void Set(string text)
            {
                text = text ?? "";
                if (Text != text) Text = text;
            }

            public int PreferredWidth
            {
                get { return DashPaint.TextWidth(Text, Font) + 2 * Px(6); }
            }

            public int PreferredHeight
            {
                get { return Txt.LineHeight(Font) + 2 * Px(6); }
            }

            protected override void Activate()
            {
                OnClick(EventArgs.Empty);
            }

            protected override void OnTextChanged(EventArgs e)
            {
                base.OnTextChanged(e);
                Invalidate();
            }

            protected override void Draw(Graphics g)
            {
                Rectangle r = new Rectangle(Point.Empty, ClientSize);
                Color c = hover && Enabled ? DashTheme.Text : baseColor;
                if (ShowRing) DashPaint.Ring(g, r, Px(6), scale);
                TextRenderer.DrawText(g, Text, Font, r, Dim(c, !Enabled), DashPaint.OneLine | TextFormatFlags.HorizontalCenter);
                if (hover && Enabled)
                {
                    int lh = Txt.LineHeight(Font);
                    int y = (Height + lh) / 2 - Px(1);
                    int tw = DashPaint.TextWidth(Text, Font);
                    int x = (Width - tw) / 2;
                    using (SolidBrush b = new SolidBrush(c))
                        g.FillRectangle(b, x, y, tw, DashTheme.BorderPx(scale));
                }
            }
        }

        // "N HP terhubung" pill in the header.
        private sealed class CountBadge : DashPainted
        {
            private Color dot = DashTheme.Dim;
            private readonly DashTween swapT;
            private string shownText = "", oldText = "";

            public CountBadge(float scale) : base(scale)
            {
                swapT = NewTween(1);
                AccessibleRole = AccessibleRole.StaticText;
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            public void Set(string text, Color dotColor)
            {
                if (Text != text) Text = text;
                if (dot.ToArgb() != dotColor.ToArgb())
                {
                    dot = dotColor;
                    Invalidate();
                }
            }

            public int PreferredWidth
            {
                get { return Px(12) + Px(8) + Px(8) + DashPaint.TextWidth(Text, Font) + Px(12); }
            }

            protected override void OnTextChanged(EventArgs e)
            {
                base.OnTextChanged(e);
                oldText = shownText;
                shownText = Text;
                swapT.Jump(oldText.Length > 0 ? 0 : 1);
                Go(swapT, 1, DashMotion.SwapMs, false);
            }

            protected override void Draw(Graphics g)
            {
                Rectangle r = new Rectangle(Point.Empty, ClientSize);
                Color fill = Dim(DashTheme.Card, !Enabled);
                DashPaint.Box(g, r, Px(8), fill, fill, 0);
                int d = Px(8);
                DashDot.Draw(g, Px(12), (Height - d) / 2f, d, Dim(dot, !Enabled));
                Rectangle tr = new Rectangle(Px(12) + d + Px(8), 0, Width - Px(12) - d - Px(8), Height);
                DashPaint.SwapText(g, oldText, Text, swapT.Value, Font, tr, Dim(DashTheme.Text, !Enabled), fill, DashPaint.OneLine, scale);
            }
        }

        // Phone outline in a 36 × 36 rounded box; dim for "HP sebelumnya".
        private sealed class PhoneIcon : DashPainted
        {
            private readonly bool active;

            public PhoneIcon(float scale, bool active) : base(scale)
            {
                this.active = active;
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            protected override void Draw(Graphics g)
            {
                bool dimmed = !Enabled;
                Rectangle r = new Rectangle(Point.Empty, ClientSize);
                Color box = Dim(DashTheme.Raised, dimmed);
                DashPaint.Box(g, r, Px(8), box, box, 0);
                float pw = Math.Max(1.5f, 1.5f * scale);
                float w = 12f * scale, h = 18f * scale;
                RectangleF ph = new RectangleF((Width - w) / 2f, (Height - h) / 2f, w, h);
                Color c = Dim(active ? DashTheme.Text : DashTheme.Muted, dimmed);
                using (Pen pen = new Pen(c, pw))
                using (GraphicsPath path = DashTheme.Round(ph, 2.5f * scale))
                {
                    g.DrawPath(pen, path);
                    float ly = ph.Bottom - 3.5f * scale;
                    g.DrawLine(pen, Width / 2f - 2f * scale, ly, Width / 2f + 2f * scale, ly);
                }
            }
        }

        // Icon of the banner: download, check or alert.
        private sealed class GlyphIcon : DashPainted
        {
            private DashIcon icon;
            private Color color = DashTheme.Text;

            public GlyphIcon(float scale, DashIcon icon) : base(scale)
            {
                this.icon = icon;
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            public void Set(DashIcon next, Color c)
            {
                if (icon == next && color == c) return;
                icon = next;
                color = c;
                Invalidate();
            }

            protected override void Draw(Graphics g)
            {
                DashIcons.Draw(g, icon, Width / 2f, Height / 2f, Width, 1f, Dim(color, !Enabled));
            }
        }

        // Rounded box with its own fill (the update banner).
        private sealed class Tinted : Panel
        {
            private readonly float scale;

            public Tinted(float scale)
            {
                this.scale = scale;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                    | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                BackColor = DashTheme.Card;
            }

            public void SetTone(Color fill)
            {
                if (BackColor.ToArgb() != fill.ToArgb()) BackColor = fill;
            }

            protected override void OnPaintBackground(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.Clear(Parent != null ? Parent.BackColor : DashTheme.Bg);
                DashPaint.Setup(g);
                DashPaint.Box(g, new Rectangle(Point.Empty, ClientSize), (int)Math.Round(16 * scale), BackColor, BackColor, 0);
            }
        }

        private sealed class LogLine
        {
            public string Time = "", Text = "";
            public Color Color;
            public int Top, Height;
        }

        // Connection log: mono, time dimmed, text coloured by kind, long
        // lines wrap. Height = Measure(width); scrolled by its parent panel.
        private sealed class LogView : DashPainted
        {
            private const TextFormatFlags WrapFlags = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            private const string EmptyText = "Belum ada catatan. HP yang tersambung atau terputus tercatat di sini.";

            private readonly Font empty;
            private List<LogLine> lines = new List<LogLine>();
            private int measuredWidth = -1, measuredHeight;

            public LogView(float scale, Font mono, Font emptyFont) : base(scale)
            {
                Font = mono;
                empty = emptyFont;
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            public void TextsChanged()
            {
                measuredWidth = -1;
                Invalidate();
            }

            public void SetLines(List<LogLine> next)
            {
                lines = next;
                measuredWidth = -1;
                Invalidate();
            }

            private int TimeWidth
            {
                get { return DashPaint.TextWidth("00:00:00", Font) + Px(12); }
            }

            private int Gap
            {
                get { return Px(8); }
            }

            public int Measure(int width)
            {
                if (width == measuredWidth) return measuredHeight;
                measuredWidth = width;
                if (lines.Count == 0)
                {
                    measuredHeight = DashPaint.Measure(DashLang.T(EmptyText), empty, Math.Max(1, width), WrapFlags).Height;
                    return measuredHeight;
                }
                int tw = Math.Max(1, width - TimeWidth);
                int y = 0;
                foreach (LogLine l in lines)
                {
                    l.Top = y;
                    l.Height = DashPaint.Measure(l.Text, Font, tw, WrapFlags).Height;
                    y += l.Height + Gap;
                }
                measuredHeight = y - Gap;
                return measuredHeight;
            }

            protected override void OnSizeChanged(EventArgs e)
            {
                base.OnSizeChanged(e);
                Measure(Width);
                Invalidate();
            }

            protected override void Draw(Graphics g)
            {
                bool dimmed = !Enabled;
                if (lines.Count == 0)
                {
                    TextRenderer.DrawText(g, DashLang.T(EmptyText), empty, new Rectangle(0, 0, Width, Height), Dim(DashTheme.Muted, dimmed), WrapFlags);
                    return;
                }
                Measure(Width);
                int tw = TimeWidth;
                int lh = Txt.LineHeight(Font);
                Rectangle clip = Rectangle.Round(g.ClipBounds);
                foreach (LogLine l in lines)
                {
                    if (l.Top > clip.Bottom || l.Top + l.Height < clip.Top) continue;
                    if (l.Time.Length > 0)
                        TextRenderer.DrawText(g, l.Time, Font, new Rectangle(0, l.Top, tw, lh), Dim(DashTheme.Muted, dimmed), DashPaint.OneLine);
                    TextRenderer.DrawText(g, l.Text, Font, new Rectangle(tw, l.Top, Math.Max(0, Width - tw), l.Height), Dim(l.Color, dimmed), WrapFlags);
                }
            }
        }

        // Scrolls with the wheel, the bar, and with the arrow keys, Page
        // Up/Down, Home and End once focused. The focus ring is drawn by the
        // card, just outside the panel.
        private sealed class DarkScrollPanel : Panel
        {
            private readonly float scale;

            public DarkScrollPanel(float scale)
            {
                this.scale = scale;
                SetStyle(ControlStyles.Selectable, true);
            }

            protected override bool IsInputKey(Keys keyData)
            {
                switch (keyData)
                {
                    case Keys.Up: case Keys.Down: case Keys.PageUp: case Keys.PageDown: case Keys.Home: case Keys.End:
                        return true;
                }
                return base.IsInputKey(keyData);
            }

            protected override void OnKeyDown(KeyEventArgs e)
            {
                base.OnKeyDown(e);
                int line = (int)Math.Round(24 * scale), y = -AutoScrollPosition.Y;
                switch (e.KeyCode)
                {
                    case Keys.Up: y -= line; break;
                    case Keys.Down: y += line; break;
                    case Keys.PageUp: y -= Height - line; break;
                    case Keys.PageDown: y += Height - line; break;
                    case Keys.Home: y = 0; break;
                    case Keys.End: y = DisplayRectangle.Height; break;
                    default: return;
                }
                AutoScrollPosition = new Point(0, Math.Max(0, y));
                e.Handled = true;
            }

            private void RingChanged()
            {
                if (Parent != null) Parent.Invalidate(Rectangle.Inflate(Bounds, (int)(8 * scale), (int)(8 * scale)));
            }

            protected override void OnGotFocus(EventArgs e)
            {
                base.OnGotFocus(e);
                RingChanged();
            }

            protected override void OnLostFocus(EventArgs e)
            {
                base.OnLostFocus(e);
                RingChanged();
            }

            public void PaintRing(Graphics g)
            {
                if (!Focused || !ShowFocusCues) return;
                DashPaint.Setup(g);
                DashPaint.Ring(g, Rectangle.Inflate(Bounds, (int)(6 * scale), (int)(6 * scale)), 8 * scale, scale);
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                Native.DarkScrollbars(Handle);
            }
        }

        private static class Native
        {
            [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)]
            private static extern int SetWindowTheme(IntPtr hwnd, string appName, string idList);

            // Dark scroll bars (Windows 10 1809+); older systems keep the light ones.
            public static void DarkScrollbars(IntPtr hwnd)
            {
                try
                {
                    SetWindowTheme(hwnd, "DarkMode_Explorer", null);
                }
                catch
                {
                }
            }
        }
    }
}
