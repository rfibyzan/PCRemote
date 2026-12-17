// NativeDash.cs: the native (WinForms) dashboard page shown in DashForm.Content
// instead of the WebView2 HTML dashboard. Same functions and texts as the HTML
// dashboard in runtime/agent/src/index.js; layout from the mockup
// (docs/mockups/redesign-shadcn.png, middle frame): header, update banner,
// "Pasangkan HP" card, then two columns (HP terhubung + Log | Pengaturan +
// Buat kode kunci baru) or one column below 860 px of content width.
//
// Apply(state) runs every 2 s. It only re-assigns texts that changed and only
// rebuilds the device rows when the devices themselves changed (ids, names,
// blocked), so scroll position, the selected tab, an open menu or confirm,
// the sticky autostart error and the busy texts of running actions survive.
// All sizes are pixels × scale; AutoScaleMode is None everywhere.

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
        private const string NoAgentText = "Gagal menghubungi agent";
        private const string RestartText = "Memuat ulang kode agent, HP tersambung lagi otomatis dalam beberapa detik";
        private const string RestartUnsupported = "Hanya tersedia bila dijalankan lewat PCRemote.exe atau start.bat";
        private const string RestartRunning = "Agent berhenti, lalu dijalankan lagi…";
        private const string RestartGaveUp = "Agent belum kembali. Cek ikon PC Remote di tray.";
        private const string UpdateInstalling = "Memasang, PC Remote akan mulai ulang…";
        private const string UpdateGaveUp = "PC Remote belum kembali. Buka lagi PCRemote.exe, lihat update.log di folder PC Remote.";
        private const int RestartGiveUpTicks = 60;
        private const int UpdateGiveUpTicks = 900;

        private enum BannerKind { None, ResultOk, ResultFailed, Update }

        private readonly float scale;
        private readonly DashClient client;
        private readonly Font fHead, fTitle, fBody, fSmall, fLabel, fCode, fMono;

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
        private readonly Panel logScroll;
        private readonly LogView logView;
        private readonly Txt recentEmpty;
        private readonly Control recentEmptyRule;
        private readonly List<Row> recentRows = new List<Row>();

        private readonly DashCard setCard;
        private readonly Txt setTitle;
        private readonly Control[] setRules = new Control[3];
        private readonly Txt autoTitle, autoSub, autoNote, restartTitle, restartSub, checkTitle, checkSub;
        private readonly DashSwitch autoSwitch;
        private readonly DashButton restartBtn, checkBtn;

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
        private string updateNote;

        public NativeDash(float scale, DashClient client)
        {
            this.scale = scale > 0f ? scale : 1f;
            this.client = client;
            float s = this.scale;
            fHead = DashTheme.Ui(16.5f * s, true);
            fTitle = DashTheme.Ui(12f * s, true);
            fBody = DashTheme.Ui(10.5f * s, false);
            fSmall = DashTheme.Ui(9.75f * s, false);
            fLabel = DashTheme.Ui(9f * s, false);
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
            count.Font = fLabel;
            SetShown(count, false);
            page.Controls.Add(count);
            connecting = AddTxt(page, fSmall, DashTheme.Muted, ConnectingText);
            connecting.Dot = DashTheme.Yellow;
            SetShown(connecting, false);

            body = new Panel();
            body.BackColor = DashTheme.Bg;
            SetShown(body, false);
            page.Controls.Add(body);

            // Banner
            banner = new Tinted(s);
            SetShown(banner, false);
            body.Controls.Add(banner);
            bannerIcon = new GlyphIcon(s);
            banner.Controls.Add(bannerIcon);
            bannerTitle = AddTxt(banner, fBody, DashTheme.Text, "");
            bannerSub = AddTxt(banner, fSmall, DashTheme.Muted, "");
            bannerSub.Wrap = true;
            bannerLink = new LinkText(s, "Catatan rilis", fBody, DashTheme.Text);
            bannerLink.Click += delegate { OpenUrl(updateUrl); };
            banner.Controls.Add(bannerLink);
            updateBtn = new DashButton(s, "Perbarui sekarang", DashButtonKind.Primary);
            updateBtn.Click += delegate { StartUpdate(); };
            banner.Controls.Add(updateBtn);

            // Pasangkan HP
            pairCard = AddCard();
            pairTitle = AddTxt(pairCard, fTitle, DashTheme.Text, "Pasangkan HP");
            pairDesc = AddTxt(pairCard, fSmall, DashTheme.Muted, "Masukkan kode sekali di HP, atau scan QR. Kode tetap sama setelah PC restart.");
            pairDesc.Wrap = true;
            codeLabel = AddTxt(pairCard, fSmall, DashTheme.Muted, "Kode pairing");
            code = AddTxt(pairCard, fCode, DashTheme.Text, "");
            copyBtn = new DashButton(s, "Salin", DashButtonKind.Outline);
            copyBtn.Click += delegate { Copy(); };
            pairCard.Controls.Add(copyBtn);
            pairRule = AddRule(pairCard);
            string[] labels = { "Wi-Fi lokal", "Internet", "Layar" };
            for (int i = 0; i < 3; i++)
            {
                statusLabel[i] = AddTxt(pairCard, fLabel, DashTheme.Muted, labels[i]);
                statusValue[i] = AddTxt(pairCard, fBody, DashTheme.Text, "");
            }
            qr = new DashQrBox(s);
            pairCard.Controls.Add(qr);

            // HP terhubung
            phonesCard = AddCard();
            phonesTitle = AddTxt(phonesCard, fTitle, DashTheme.Text, "HP terhubung");
            phonesDesc = AddTxt(phonesCard, fSmall, DashTheme.Muted, "Perangkat yang sedang memakai PC ini.");
            phonesEmptyRule = AddRule(phonesCard);
            phonesEmpty = AddTxt(phonesCard, fSmall, DashTheme.Muted, "Belum ada HP terhubung. Buka aplikasi dan scan QR.");
            phonesEmpty.Wrap = true;

            // Log koneksi | HP sebelumnya
            logCard = AddCard();
            tabs = new DashTabs(s);
            tabs.Items = new string[] { "Log koneksi", "HP sebelumnya (0)" };
            tabs.SelectedChanged += delegate { Relayout(); };
            logCard.Controls.Add(tabs);
            logScroll = new DarkScrollPanel();
            logScroll.AutoScroll = true;
            logScroll.BackColor = DashTheme.Card;
            logCard.Controls.Add(logScroll);
            logView = new LogView(s, fMono, fSmall);
            logScroll.Controls.Add(logView);
            recentEmptyRule = AddRule(logCard);
            recentEmpty = AddTxt(logCard, fSmall, DashTheme.Muted, "Belum ada.");

            // Pengaturan
            setCard = AddCard();
            setTitle = AddTxt(setCard, fTitle, DashTheme.Text, "Pengaturan");
            for (int i = 0; i < 3; i++) setRules[i] = AddRule(setCard);
            autoTitle = AddTxt(setCard, fBody, DashTheme.Text, "Mulai bersama Windows");
            autoSub = AddTxt(setCard, fSmall, DashTheme.Muted, "Tanpa prompt UAC. Ada di Task Manager › Startup.");
            autoSub.Wrap = true;
            autoNote = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            autoNote.Wrap = true;
            autoSwitch = new DashSwitch(s);
            autoSwitch.AccessibleName = "Mulai bersama Windows";
            autoSwitch.Enabled = false;
            autoSwitch.CheckedChanged += delegate { ToggleAutostart(); };
            setCard.Controls.Add(autoSwitch);
            restartTitle = AddTxt(setCard, fBody, DashTheme.Text, "Mulai ulang agent");
            restartSub = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            restartSub.Wrap = true;
            restartBtn = new DashButton(s, "Mulai ulang", DashButtonKind.Outline);
            restartBtn.Click += delegate { StartRestart(); };
            setCard.Controls.Add(restartBtn);
            checkTitle = AddTxt(setCard, fBody, DashTheme.Text, "Pembaruan");
            checkSub = AddTxt(setCard, fSmall, DashTheme.Muted, "");
            checkSub.Wrap = true;
            checkBtn = new DashButton(s, "Cek", DashButtonKind.Outline);
            checkBtn.Click += delegate { StartCheck(); };
            setCard.Controls.Add(checkBtn);

            // Buat kode kunci baru
            keyCard = AddCard();
            keyCard.Danger = true;
            keyTitle = AddTxt(keyCard, fTitle, DashTheme.Red, "Buat kode kunci baru");
            keyDesc = AddTxt(keyCard, fSmall, DashTheme.Muted, "Semua HP yang sudah dipasangkan harus pairing ulang.");
            keyDesc.Wrap = true;
            keyBtn = new DashButton(s, "Buat ulang kode", DashButtonKind.Danger);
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
                copyBtn.Kind = DashButtonKind.Outline;
                copyBtn.Text = "Salin";
                Relayout();
            };
            restartTimer = new Timer();
            restartTimer.Interval = 1000;
            restartTimer.Tick += delegate { RestartTick(); };
            updateTimer = new Timer();
            updateTimer.Interval = 1000;
            updateTimer.Tick += delegate { UpdateTick(); };

            Relayout();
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
                SetShown(connecting, true);
                body.Enabled = false;
                count.Enabled = false;
                Relayout();
                return;
            }
            last = s;
            SetShown(connecting, false);

            headSub.Set(s.Version.Length > 0 ? s.Name + " · " + s.Version : s.Name);
            count.Set(s.Phones.Count + " HP terhubung", s.Phones.Count > 0 ? DashTheme.Green : DashTheme.Dim);
            SetShown(count, true);

            ApplyBanner(s);
            ApplyPair(s);
            ApplyPhones(s);
            ApplyLog(s);
            ApplyRecent(s);
            ApplySettings(s);

            creditUrl = s.CreditUrl;
            credit.Set(s.CreditText);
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
                banner.SetTone(DashTheme.Blend(tone, DashTheme.Bg, 0.1f), DashTheme.Blend(tone, DashTheme.Bg, 0.4f));
                bannerTag = s.UpdateResult.Tag;
                bannerTitle.Set(ok
                    ? "PC Remote diperbarui ke " + bannerTag + " ✓"
                    : "Pembaruan ke " + bannerTag + " gagal, versi lama dipakai lagi. Lihat update.log di folder PC Remote.");
                bannerTitle.Wrap = true;
                SetShown(bannerIcon, false);
                SetShown(bannerSub, false);
                SetShown(bannerLink, false);
                SetShown(updateBtn, false);
            }
            else if (kind == BannerKind.Update)
            {
                banner.SetTone(DashTheme.Card, DashTheme.Line);
                if (s.Update != null && !updateRunning)
                {
                    bannerTag = s.Update.Tag;
                    updateUrl = s.Update.Url;
                    SetShown(updateBtn, s.Update.Size > 0);
                    SetShown(bannerSub, s.Update.Size > 0 || updateNote != null);
                    bannerSub.Set(updateNote ?? "Unduh dan pasang otomatis (" + DashText.SizeMb(s.Update.Size) + " MB). Pengaturan dan pairing tetap.");
                }
                bannerTitle.Set("Versi baru " + bannerTag + " tersedia");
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
            statusValue[0].Set(s.Lan ? (s.Ip.Length > 0 ? "Siap · " + s.Ip : "Siap") : "Belum ada jaringan");
            statusValue[0].Dot = s.Lan ? DashTheme.Green : DashTheme.Yellow;
            statusValue[1].Set(DashText.InternetText(s.Internet, s.Tunnel));
            statusValue[1].Dot = s.Internet ? DashTheme.Green : DashTheme.Yellow;
            statusValue[2].Set(s.Monitors + " monitor");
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
            for (int i = 0; i < phoneRows.Count; i++) phoneRows[i].Meta.Set(DashText.OnlineLine(s.Phones[i], s.Now));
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
            for (int i = 0; i < recentRows.Count; i++) recentRows[i].Meta.Set(DashText.RecentLine(s.Recent[i], s.Now));
            tabs.SetText(1, "HP sebelumnya (" + s.Recent.Count + ")");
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
                line.Text = l.Text;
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
            checkSub.Set(checkNote ?? s.CheckText);
            checkBtn.Enabled = s.Version.Length > 0;
        }

        private void ShowAutoNote(DashAuto a)
        {
            if (autoError != null)
            {
                autoNote.Set(autoError);
                autoNote.SetColor(DashTheme.Red);
            }
            else
            {
                autoNote.Set(a.On ? a.Note : a.Reason);
                autoNote.SetColor(a.Available ? DashTheme.Muted : DashTheme.Red);
            }
            SetShown(autoNote, autoNote.Text.Length > 0);
        }

        private void ShowRestart()
        {
            bool supported = last != null && last.RestartSupported;
            restartSub.Set(restartRunning ? RestartRunning : restartNote ?? (supported ? RestartText : RestartUnsupported));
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
            r.Meta = AddTxt(card, fSmall, DashTheme.Muted, "");
            if (online)
            {
                DashButton kick = new DashButton(scale, "Putuskan", DashButtonKind.Outline);
                kick.Click += delegate { Device("kick", id, kick); };
                DashButton more = new DashButton(scale, "⋯", DashButtonKind.Outline);
                more.AutoWidth = false;
                more.Width = Px(36);
                more.AccessibleName = "Lainnya";
                more.Click += delegate { ShowMenu(more, id, name); };
                r.B1 = kick;
                r.B2 = more;
            }
            else
            {
                r.Meta.Badge = p.Blocked ? "Diblokir" : "";
                DashButton b1;
                if (p.Blocked)
                {
                    b1 = new DashButton(scale, "Buka blokir", DashButtonKind.Outline);
                    b1.Click += delegate { Device("unblock", id, b1); };
                }
                else
                {
                    b1 = new DashButton(scale, "Blokir", DashButtonKind.Danger);
                    b1.Click += delegate { Block(id, name); };
                }
                DashButton forget = new DashButton(scale, "Hapus", DashButtonKind.Outline);
                forget.Click += delegate { Forget(id, name); };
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

            int badgeW = Shown(count) ? count.PreferredWidth : 0;
            int titleH = LineH(fHead) + Px(4);
            head.SetBounds(x0, y, Math.Max(0, cw - badgeW - Px(16)), titleH);
            if (Shown(count)) count.SetBounds(x0 + cw - badgeW, y + (titleH - Px(22)) / 2, badgeW, Px(22));
            y += titleH + Px(2);
            int subH = LineH(fSmall);
            headSub.SetBounds(x0, y, cw, subH);
            y += subH + Px(24);

            if (Shown(connecting))
            {
                int ch = LineH(fSmall);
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
                int tw = bw - 2 * padX;
                int th = bannerTitle.Measure(tw);
                bannerTitle.SetBounds(padX, padY, tw, th);
                return th + 2 * padY;
            }
            int icon = Px(20);
            int tx = padX + icon + Px(14);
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
            int lh = LineH(fLabel), vh = LineH(fBody);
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
            int nh = LineH(fBody), mh = Math.Max(LineH(fSmall), r.Meta.Badge.Length > 0 ? Px(20) : 0);
            int textH = nh + Px(2) + mh;
            int h = Math.Max(icon, Math.Max(textH, r.B1.Height));
            r.Icon.SetBounds(p, y + (h - icon) / 2, icon, icon);
            int bx = w - p - r.B2.Width;
            r.B2.Location = new Point(bx, y + (h - r.B2.Height) / 2);
            bx -= Px(8) + r.B1.Width;
            r.B1.Location = new Point(bx, y + (h - r.B1.Height) / 2);
            int tx = p + icon + Px(12);
            int tw = Math.Max(0, bx - Px(16) - tx);
            int ty = y + (h - textH) / 2;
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
            return y;
        }

        private int SettingRow(int i, int w, int y, Txt title, Txt sub, Txt extra, Control right)
        {
            int b = DashTheme.BorderPx(scale), p = Px(24);
            setRules[i].SetBounds(b, y, w - 2 * b, b);
            y += b + Px(16);
            int tw = Math.Max(Px(80), w - 2 * p - right.Width - Px(16));
            int th = LineH(fBody);
            int sh = sub.Measure(tw);
            int eh = extra != null ? extra.Measure(tw) : 0;
            int textH = th + Px(3) + sh + (eh > 0 ? Px(4) + eh : 0);
            int h = Math.Max(textH, right.Height);
            int ty = y + (h - textH) / 2;
            title.SetBounds(p, ty, tw, th);
            ty += th + Px(3);
            sub.SetBounds(p, ty, tw, sh);
            if (extra != null) extra.SetBounds(p, ty + sh + Px(4), tw, eh);
            right.Location = new Point(w - p - right.Width, y + (Math.Min(h, th + Px(3) + sh) - right.Height) / 2);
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
                return;
            }
            // Same button, so keyboard focus stays on it (like the HTML).
            copyTimer.Stop();
            copyBtn.Kind = DashButtonKind.Success;
            copyBtn.Text = "Tersalin ✓";
            Relayout();
            copyTimer.Start();
        }

        private void Device(string action, string id, DashButton b)
        {
            if (client == null) return;
            if (b != null) b.Busy = true;
            client.Post(this, "/api/device/" + action, Json("id", id), delegate(IDictionary<string, object> r)
            {
                if (b != null && !b.IsDisposed) b.Busy = false;
                client.RefreshNow();
            });
        }

        private void Block(string id, string name)
        {
            if (client == null) return;
            if (!Ask("Blokir " + name + "?", "HP ini tidak bisa konek sampai dibuka blokirnya.", "Blokir", true)) return;
            Device("block", id, null);
        }

        private void Forget(string id, string name)
        {
            if (client == null) return;
            if (!Ask("Hapus " + name + " dari daftar?", "", "Hapus", true)) return;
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
            menu.Add("Blokir", true, delegate { Block(id, name); });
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
            autoSwitch.Enabled = false;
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
                    if (!IsOk(r)) autoError = "Gagal: " + ErrorText(r);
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
            restartBtn.Text = "Memulai ulang…";
            restartBtn.Busy = true;
            ShowRestart();
            Relayout();
            client.Post(this, "/api/restart", "{}", delegate(IDictionary<string, object> r)
            {
                if (r == null) EndRestart(NoAgentText, false);
                else if (IsFalse(r)) EndRestart("Gagal: " + ErrorText(r), false);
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
            restartBtn.Text = "Mulai ulang";
            ShowRestart();
            Relayout();
        }

        private void StartCheck()
        {
            if (client == null || checkRunning) return;
            checkRunning = true;
            checkBtn.Text = "Mengecek…";
            checkBtn.Busy = true;
            Relayout();
            client.Post(this, "/api/update/check", "{}", delegate(IDictionary<string, object> r)
            {
                checkRunning = false;
                checkBtn.Busy = false;
                checkBtn.Text = "Cek";
                string note;
                if (r == null) note = NoAgentText;
                else
                {
                    string t = Str(r, "text");
                    note = t.Length > 0 ? t : "Gagal mengecek";
                    if (Get(r, "update") != null) client.RefreshNow();
                }
                checkNote = note;
                checkNoteBase = last != null ? last.CheckText : "";
                checkSub.Set(note);
                Relayout();
            });
        }

        private void StartUpdate()
        {
            if (client == null || updateRunning) return;
            string tag = bannerTag;
            if (!Ask("Perbarui PC Remote ke " + tag + "?", "HP akan terputus sebentar, lalu tersambung lagi otomatis.", "Perbarui sekarang", false)) return;
            if (updateRunning) return;
            updateRunning = true;
            updateBtn.Text = "Memperbarui…";
            updateBtn.Busy = true;
            Relayout();
            client.Post(this, "/api/update", "{}", delegate(IDictionary<string, object> r)
            {
                if (r == null) EndUpdate(NoAgentText, "Perbarui sekarang");
                else if (IsFalse(r)) EndUpdate("Gagal: " + ErrorText(r), "Perbarui sekarang");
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
            bannerSub.Set(text);
            Relayout();
        }

        private void EndUpdate(string note, string label)
        {
            updateTimer.Stop();
            updateRunning = false;
            updateBtn.Busy = false;
            updateBtn.Text = label;
            updateNote = note;
            if (note != null) SetUpdateNote(note);
            else if (last != null) ApplyBanner(last);
            Relayout();
        }

        private void Revoke()
        {
            if (client == null || keyBtn.Busy) return;
            if (!Ask("Buat kode kunci baru", "Semua HP harus pairing ulang dengan kode baru. Lanjutkan?", "Buat ulang kode", true)) return;
            keyBtn.Busy = true;
            client.Post(this, "/revoke", "{}", delegate(IDictionary<string, object> r)
            {
                keyBtn.Busy = false;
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
        // disabled (e.g. through `body` while the agent is away).
        private sealed class Txt : DashPainted
        {
            private const TextFormatFlags WrapFlags = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            private Color color;
            private Color dot = Color.Empty;
            private string badge = "";
            public bool Wrap;

            public Txt(float scale, Font font, Color color) : base(scale)
            {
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
                h = TextRenderer.MeasureText("Ag", f, new Size(int.MaxValue, int.MaxValue),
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
                get { return DashTheme.Ui(9f * scale, false); }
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
                return TextRenderer.MeasureText(Text, Font, new Size(w, int.MaxValue), WrapFlags).Height;
            }

            protected override void OnTextChanged(EventArgs e)
            {
                base.OnTextChanged(e);
                Invalidate();
            }

            protected override void Draw(Graphics g)
            {
                bool dimmed = !Enabled;
                int x = 0;
                int lh = Math.Min(Height, LineHeight(Font));
                if (!dot.IsEmpty)
                {
                    int d = Px(8);
                    DashDot.Draw(g, x, (lh - d) / 2f, d, Dim(dot, dimmed));
                    x += d + Px(8);
                }
                if (badge.Length > 0)
                {
                    int bw = BadgeWidth, bh = Math.Min(Height, Px(20));
                    Rectangle br = new Rectangle(x, (Height - bh) / 2, bw, bh);
                    Color fill = Dim(DashTheme.Blend(DashTheme.Red, BackColor, 0.14f), dimmed);
                    DashPaint.Box(g, br, Px(6), fill, fill, 0);
                    TextRenderer.DrawText(g, badge, BadgeFont, br, Dim(DashTheme.Red, dimmed), DashPaint.OneLine | TextFormatFlags.HorizontalCenter);
                    x += bw + Px(8);
                }
                Rectangle r = new Rectangle(x, 0, Math.Max(0, Width - x), Height);
                Color c = Dim(color, dimmed);
                if (Wrap) TextRenderer.DrawText(g, Text, Font, r, c, WrapFlags);
                else TextRenderer.DrawText(g, Text, Font, r, c, DashPaint.OneLine);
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

            public CountBadge(float scale) : base(scale)
            {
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
                get { return Px(10) + Px(6) + Px(6) + DashPaint.TextWidth(Text, Font) + Px(10); }
            }

            protected override void OnTextChanged(EventArgs e)
            {
                base.OnTextChanged(e);
                Invalidate();
            }

            protected override void Draw(Graphics g)
            {
                Rectangle r = new Rectangle(Point.Empty, ClientSize);
                DashPaint.Box(g, r, Px(6), BackColor, DashTheme.Line, DashTheme.BorderPx(scale));
                int d = Px(6);
                DashDot.Draw(g, Px(10), (Height - d) / 2f, d, Dim(dot, !Enabled));
                Rectangle tr = new Rectangle(Px(10) + d + Px(6), 0, Width - Px(10) - d - Px(6), Height);
                TextRenderer.DrawText(g, Text, Font, tr, Dim(DashTheme.Text, !Enabled), DashPaint.OneLine);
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
                Color box = Dim(DashTheme.Line, dimmed);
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

        // Download glyph of the update banner.
        private sealed class GlyphIcon : DashPainted
        {
            public GlyphIcon(float scale) : base(scale)
            {
                TabStop = false;
                SetStyle(ControlStyles.Selectable, false);
            }

            protected override void Draw(Graphics g)
            {
                float s = Width / 20f;
                using (Pen pen = new Pen(Dim(DashTheme.Text, !Enabled), Math.Max(1.5f, 1.6f * s)))
                {
                    pen.StartCap = LineCap.Round;
                    pen.EndCap = LineCap.Round;
                    pen.LineJoin = LineJoin.Round;
                    g.DrawLine(pen, 10 * s, 2.5f * s, 10 * s, 12.5f * s);
                    g.DrawLines(pen, new PointF[] { new PointF(6 * s, 8.5f * s), new PointF(10 * s, 12.5f * s), new PointF(14 * s, 8.5f * s) });
                    g.DrawLines(pen, new PointF[] { new PointF(3 * s, 13 * s), new PointF(3 * s, 17 * s), new PointF(17 * s, 17 * s), new PointF(17 * s, 13 * s) });
                }
            }
        }

        // Rounded box with its own fill and border (the update banner).
        private sealed class Tinted : Panel
        {
            private readonly float scale;
            private Color border = DashTheme.Line;

            public Tinted(float scale)
            {
                this.scale = scale;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                    | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
                BackColor = DashTheme.Card;
            }

            public void SetTone(Color fill, Color line)
            {
                if (BackColor.ToArgb() != fill.ToArgb()) BackColor = fill;
                if (border.ToArgb() != line.ToArgb())
                {
                    border = line;
                    Invalidate();
                }
            }

            protected override void OnPaintBackground(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.Clear(Parent != null ? Parent.BackColor : DashTheme.Bg);
                DashPaint.Setup(g);
                DashPaint.Box(g, new Rectangle(Point.Empty, ClientSize), (int)Math.Round(12 * scale), BackColor, border, DashTheme.BorderPx(scale));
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
                    measuredHeight = Txt.LineHeight(empty);
                    return measuredHeight;
                }
                int tw = Math.Max(1, width - TimeWidth);
                int y = 0;
                foreach (LogLine l in lines)
                {
                    l.Top = y;
                    l.Height = TextRenderer.MeasureText(l.Text, Font, new Size(tw, int.MaxValue), WrapFlags).Height;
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
                    TextRenderer.DrawText(g, "Kosong.", empty, new Rectangle(0, 0, Width, Txt.LineHeight(empty)), Dim(DashTheme.Muted, dimmed), DashPaint.OneLine);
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

        private sealed class DarkScrollPanel : Panel
        {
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
