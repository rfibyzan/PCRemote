// DashControls.cs: the painted building blocks of the native dashboard
// (NativeDash.cs): card, button, switch, segmented tabs, QR box, status dot,
// confirm dialog and the "⋯" menu. Colours and fonts come from DashTheme.
//
// Every control gets its scale (1.0 = 96 DPI) in the constructor and never
// reads the screen DPI, so Control.DrawToBitmap gives the same picture at any
// scale as the screen does. Painting happens in OnPaint on an opaque
// background (the parent's colour first, then the shape), shapes with GDI+
// anti-aliasing, text with TextRenderer (GDI, ClearType like the WinForms
// labels around it).

using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PCRemote
{
    // ------------------------------------------------------------------ card

    // Rounded card: Card fill, 1 px Line border (DangerBg when Danger),
    // radius 12. Children inherit BackColor = Card. Default Padding 24.
    internal sealed class DashCard : Panel
    {
        private readonly float scale;
        private bool danger;

        public DashCard(float scale)
        {
            this.scale = scale > 0f ? scale : 1f;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            DoubleBuffered = true;
            BackColor = DashTheme.Card;
            Padding = new Padding(Px(24));
        }

        public bool Danger
        {
            get { return danger; }
            set
            {
                if (danger == value) return;
                danger = value;
                Invalidate();
            }
        }

        public int Px(int v)
        {
            return (int)Math.Round(v * scale);
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(Parent != null ? Parent.BackColor : DashTheme.Bg);
            DashPaint.Setup(g);
            DashPaint.Box(g, new Rectangle(Point.Empty, ClientSize), Px(12), BackColor,
                danger ? DashTheme.DangerBg : DashTheme.Line, DashTheme.BorderPx(scale));
        }

        protected override void OnParentBackColorChanged(EventArgs e)
        {
            base.OnParentBackColorChanged(e);
            Invalidate();
        }
    }

    // --------------------------------------------------------- shared paint

    internal static class DashPaint
    {
        public const TextFormatFlags OneLine = TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix
            | TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis;

        public static void Setup(Graphics g)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            // Pixel i covers [i, i + 1]: integer rectangles fill whole pixels.
            g.PixelOffsetMode = PixelOffsetMode.Half;
        }

        // Rounded box with a crisp border: the border colour fills the whole
        // shape, the fill colour the shape inset by the border width.
        public static void Box(Graphics g, Rectangle r, float radius, Color fill, Color border, int borderPx)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            if (border.ToArgb() != fill.ToArgb() && borderPx > 0)
            {
                using (GraphicsPath p = DashTheme.Round(r, radius))
                using (SolidBrush b = new SolidBrush(border))
                    g.FillPath(b, p);
                r.Inflate(-borderPx, -borderPx);
                radius = Math.Max(0f, radius - borderPx);
                if (r.Width <= 0 || r.Height <= 0) return;
            }
            using (GraphicsPath p = DashTheme.Round(r, radius))
            using (SolidBrush b = new SolidBrush(fill))
                g.FillPath(b, p);
        }

        // Keyboard focus ring drawn just inside r.
        public static void Ring(Graphics g, Rectangle r, float radius, float scale)
        {
            float w = Math.Max(2f, (float)Math.Round(2f * scale));
            RectangleF rf = new RectangleF(r.X + w / 2f, r.Y + w / 2f, r.Width - w, r.Height - w);
            if (rf.Width <= 0 || rf.Height <= 0) return;
            using (GraphicsPath p = DashTheme.Round(rf, Math.Max(0f, radius - w / 2f)))
            using (Pen pen = new Pen(DashTheme.Focus, w))
                g.DrawPath(pen, p);
        }

        public static int TextWidth(string text, Font font)
        {
            if (string.IsNullOrEmpty(text)) return 0;
            return TextRenderer.MeasureText(text, font, new Size(int.MaxValue, int.MaxValue),
                TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding).Width;
        }
    }

    // Base for the painted controls: scale, Px, double-buffered OnPaint on
    // an opaque background (BackColor, which is the parent's unless set).
    internal abstract class DashPainted : Control
    {
        protected readonly float scale;

        protected DashPainted(float scale)
        {
            this.scale = scale > 0f ? scale : 1f;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            DoubleBuffered = true;
        }

        public int Px(int v)
        {
            return (int)Math.Round(v * scale);
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            // Everything is drawn in OnPaint.
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            DashPaint.Setup(g);
            Draw(g);
        }

        protected abstract void Draw(Graphics g);

        // Colour as painted: half way to the background while dimmed.
        protected Color Dim(Color c, bool dimmed)
        {
            return dimmed ? DashTheme.Blend(c, BackColor, 0.5f) : c;
        }
    }

    // Base for click-like controls: hover/press state, keyboard activation
    // (Enter on key down, Space on key up), no focus steal on mouse click.
    internal abstract class DashPressable : DashPainted
    {
        protected bool hover, pressed;
        private bool spaceDown;

        protected DashPressable(float scale) : base(scale)
        {
            SetStyle(ControlStyles.Selectable, true);
            SetStyle(ControlStyles.StandardClick | ControlStyles.StandardDoubleClick, false);
            TabStop = true;
            Cursor = Cursors.Hand;
        }

        protected virtual bool CanPress
        {
            get { return Enabled; }
        }

        protected bool ShowRing
        {
            get { return Focused && ShowFocusCues; }
        }

        // The user activated the control (mouse up inside, Enter, Space).
        protected abstract void Activate();

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            hover = true;
            Invalidate();
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            hover = false;
            Invalidate();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left || !CanPress) return;
            pressed = true;
            Invalidate();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            bool inside = ClientRectangle.Contains(e.Location);
            if (inside != hover)
            {
                hover = inside;
                Invalidate();
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left || !pressed) return;
            pressed = false;
            Invalidate();
            if (CanPress && ClientRectangle.Contains(e.Location)) Activate();
        }

        protected override bool IsInputKey(Keys keyData)
        {
            if (keyData == Keys.Enter || keyData == Keys.Space) return true;
            return base.IsInputKey(keyData);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (!CanPress) return;
            if (e.KeyCode == Keys.Enter)
            {
                e.Handled = true;
                Activate();
            }
            else if (e.KeyCode == Keys.Space && !spaceDown)
            {
                e.Handled = true;
                spaceDown = true;
                pressed = true;
                Invalidate();
            }
        }

        protected override void OnKeyUp(KeyEventArgs e)
        {
            base.OnKeyUp(e);
            if (e.KeyCode != Keys.Space || !spaceDown) return;
            e.Handled = true;
            spaceDown = false;
            pressed = false;
            Invalidate();
            if (CanPress) Activate();
        }

        protected override void OnGotFocus(EventArgs e)
        {
            base.OnGotFocus(e);
            Invalidate();
        }

        protected override void OnLostFocus(EventArgs e)
        {
            base.OnLostFocus(e);
            spaceDown = false;
            pressed = false;
            Invalidate();
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            base.OnEnabledChanged(e);
            hover = false;
            pressed = false;
            spaceDown = false;
            Invalidate();
        }
    }

    // ---------------------------------------------------------------- button

    // Success: green text on a 14 % green tint, for a short "done" state
    // ("Tersalin ✓") shown on the same button so focus stays put.
    internal enum DashButtonKind { Outline, Primary, Danger, Success }

    // Height 36, radius 8, width = text + 2 × 14 (AutoWidth, on by default;
    // set AutoWidth = false to keep a fixed Width). Click fires on mouse up
    // inside, Enter or Space. Disabled or Busy: drawn at 50 %, no clicks
    // (Busy keeps the button focusable so focus does not jump away).
    internal sealed class DashButton : DashPressable
    {
        private static readonly Color PressOutline = Color.FromArgb(63, 63, 70);   // #3f3f46
        private static readonly Color PressPrimary = Color.FromArgb(212, 212, 216); // #d4d4d8
        private static readonly Color PressDanger = Color.FromArgb(185, 28, 28);    // #b91c1c

        private DashButtonKind kind;
        private bool busy;
        private bool autoWidth = true;

        public DashButton(float scale) : this(scale, "", DashButtonKind.Outline)
        {
        }

        public DashButton(float scale, string text, DashButtonKind kind) : base(scale)
        {
            this.kind = kind;
            AccessibleRole = AccessibleRole.PushButton;
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Height = Px(36);
            Text = text ?? "";
            Fit();
        }

        public DashButtonKind Kind
        {
            get { return kind; }
            set
            {
                if (kind == value) return;
                kind = value;
                Invalidate();
            }
        }

        public bool Busy
        {
            get { return busy; }
            set
            {
                if (busy == value) return;
                busy = value;
                pressed = false;
                Cursor = busy ? Cursors.Default : Cursors.Hand;
                Invalidate();
            }
        }

        public bool AutoWidth
        {
            get { return autoWidth; }
            set
            {
                autoWidth = value;
                Fit();
            }
        }

        // Text width (measured with the paint font) + 2 × 14 px padding.
        public int PreferredWidth
        {
            get { return DashPaint.TextWidth(Text, Font) + 2 * Px(14); }
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            return new Size(PreferredWidth, Px(36));
        }

        protected override bool CanPress
        {
            get { return Enabled && !busy; }
        }

        protected override void Activate()
        {
            OnClick(EventArgs.Empty);
        }

        protected override void OnTextChanged(EventArgs e)
        {
            base.OnTextChanged(e);
            Fit();
            Invalidate();
        }

        protected override void OnFontChanged(EventArgs e)
        {
            base.OnFontChanged(e);
            Fit();
            Invalidate();
        }

        private void Fit()
        {
            if (autoWidth) Width = PreferredWidth;
        }

        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled || busy;
            bool down = pressed && !dimmed;
            bool over = hover && !dimmed;
            Color fill, border, fg;
            switch (kind)
            {
                case DashButtonKind.Primary:
                    fill = down ? PressPrimary : over ? DashTheme.HoverPrimary : DashTheme.Primary;
                    border = fill;
                    fg = DashTheme.OnPrimary;
                    break;
                case DashButtonKind.Success:
                    fill = DashTheme.Blend(DashTheme.Green, BackColor, 0.14f);
                    border = fill;
                    fg = DashTheme.Green;
                    break;
                case DashButtonKind.Danger:
                    fill = down ? PressDanger : over ? DashTheme.HoverDanger : DashTheme.DangerBg;
                    border = fill;
                    fg = DashTheme.Text;
                    break;
                default:
                    fill = down ? PressOutline : over ? DashTheme.HoverOutline : BackColor;
                    border = DashTheme.Line;
                    fg = DashTheme.Text;
                    break;
            }
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            DashPaint.Box(g, r, Px(8), Dim(fill, dimmed), Dim(border, dimmed), DashTheme.BorderPx(scale));
            if (ShowRing) DashPaint.Ring(g, r, Px(8), scale);

            Rectangle tr = Rectangle.Inflate(r, -Px(8), 0);
            TextRenderer.DrawText(g, Text, Font, tr, Dim(fg, dimmed), DashPaint.OneLine | TextFormatFlags.HorizontalCenter);
        }
    }

    // ---------------------------------------------------------------- switch

    // 44 × 24 pill. Off: Line track, Text knob. On: Primary track, OnPrimary
    // knob. CheckedChanged fires only when the user toggles it.
    internal sealed class DashSwitch : DashPressable
    {
        private static readonly Color HoverOff = Color.FromArgb(63, 63, 70); // #3f3f46

        private bool on;

        public event EventHandler CheckedChanged;

        public DashSwitch(float scale) : base(scale)
        {
            AccessibleRole = AccessibleRole.CheckButton;
            AccessibleDescription = "Nonaktif";
            Size = new Size(Px(44), Px(24));
        }

        // Setting this from code repaints but does not raise CheckedChanged.
        public bool Checked
        {
            get { return on; }
            set
            {
                if (on == value) return;
                on = value;
                AccessibleDescription = on ? "Aktif" : "Nonaktif";
                Invalidate();
            }
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            return new Size(Px(44), Px(24));
        }

        protected override void Activate()
        {
            Checked = !on;
            EventHandler h = CheckedChanged;
            if (h != null) h(this, EventArgs.Empty);
        }


        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled;
            bool over = hover && !dimmed;
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            Color track = on ? (over ? DashTheme.HoverPrimary : DashTheme.Primary) : (over ? HoverOff : DashTheme.Line);
            DashPaint.Box(g, r, r.Height / 2f, Dim(track, dimmed), Dim(track, dimmed), 0);
            if (ShowRing) DashPaint.Ring(g, r, r.Height / 2f, scale);

            int inset = Px(2);
            int d = r.Height - 2 * inset;
            int x = on ? r.Width - inset - d : inset;
            using (SolidBrush b = new SolidBrush(Dim(on ? DashTheme.OnPrimary : DashTheme.Text, dimmed)))
                g.FillEllipse(b, x, inset, d, d);
        }
    }

    // ------------------------------------------------------------------ tabs

    // Segmented tabs: Line track (radius 8, 4 px inset), selected segment Bg
    // (radius 6) with Text, others Muted (Text on hover). Height 36, width
    // fits the items (segment = text + 2 × 12). Click or Left/Right/Home/End
    // selects. SelectedChanged fires whenever Selected changes value (user or
    // code).
    internal sealed class DashTabs : DashPainted
    {
        private string[] items = new string[0];
        private int selected;
        private int hoverIndex = -1;

        public event EventHandler SelectedChanged;

        public DashTabs(float scale) : base(scale)
        {
            SetStyle(ControlStyles.Selectable, true);
            TabStop = true;
            Cursor = Cursors.Hand;
            AccessibleRole = AccessibleRole.PageTabList;
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Height = Px(36);
            Fit();
        }

        public string[] Items
        {
            get { return (string[])items.Clone(); }
            set
            {
                items = value != null ? (string[])value.Clone() : new string[0];
                for (int i = 0; i < items.Length; i++) if (items[i] == null) items[i] = "";
                hoverIndex = -1;
                Fit();
                Invalidate();
                if (selected >= items.Length) Selected = Math.Max(0, items.Length - 1);
            }
        }

        // Renames one item (e.g. "HP sebelumnya (3)"); refits the width.
        public void SetText(int index, string text)
        {
            if (index < 0 || index >= items.Length) return;
            text = text ?? "";
            if (items[index] == text) return;
            items[index] = text;
            Fit();
            Invalidate();
        }

        public int Selected
        {
            get { return selected; }
            set
            {
                int v = items.Length == 0 ? 0 : Math.Max(0, Math.Min(items.Length - 1, value));
                if (v == selected) return;
                selected = v;
                Invalidate();
                EventHandler h = SelectedChanged;
                if (h != null) h(this, EventArgs.Empty);
            }
        }

        public int PreferredWidth
        {
            get
            {
                int w = 2 * Px(4);
                foreach (string s in items) w += SegmentWidth(s);
                return w;
            }
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            return new Size(PreferredWidth, Px(36));
        }

        private int SegmentWidth(string s)
        {
            return DashPaint.TextWidth(s, Font) + 2 * Px(12);
        }

        private Rectangle Segment(int index)
        {
            int x = Px(4);
            for (int i = 0; i < index; i++) x += SegmentWidth(items[i]);
            return new Rectangle(x, Px(4), SegmentWidth(items[index]), Height - 2 * Px(4));
        }

        private int HitTest(Point p)
        {
            for (int i = 0; i < items.Length; i++)
                if (Segment(i).Contains(p)) return i;
            return -1;
        }

        private void Fit()
        {
            Width = PreferredWidth;
        }

        protected override void OnFontChanged(EventArgs e)
        {
            base.OnFontChanged(e);
            Fit();
            Invalidate();
        }

        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled;
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            Color track = Dim(DashTheme.Line, dimmed);
            DashPaint.Box(g, r, Px(8), track, track, 0);
            for (int i = 0; i < items.Length; i++)
            {
                Rectangle s = Segment(i);
                bool sel = i == selected;
                if (sel)
                {
                    Color bg = Dim(DashTheme.Bg, dimmed);
                    DashPaint.Box(g, s, Px(6), bg, bg, 0);
                    if (Focused && ShowFocusCues) DashPaint.Ring(g, s, Px(6), scale);
                }
                Color fg = sel || (i == hoverIndex && Enabled) ? DashTheme.Text : DashTheme.Muted;
                TextRenderer.DrawText(g, items[i], Font, s, Dim(fg, dimmed), DashPaint.OneLine | TextFormatFlags.HorizontalCenter);
            }
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            int h = HitTest(e.Location);
            if (h != hoverIndex)
            {
                hoverIndex = h;
                Invalidate();
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            hoverIndex = -1;
            Invalidate();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left || !Enabled) return;
            int h = HitTest(e.Location);
            if (h >= 0) Selected = h;
        }

        protected override bool IsInputKey(Keys keyData)
        {
            if (keyData == Keys.Left || keyData == Keys.Right || keyData == Keys.Home || keyData == Keys.End) return true;
            return base.IsInputKey(keyData);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (items.Length == 0) return;
            if (e.KeyCode == Keys.Left) Selected = selected - 1;
            else if (e.KeyCode == Keys.Right) Selected = selected + 1;
            else if (e.KeyCode == Keys.Home) Selected = 0;
            else if (e.KeyCode == Keys.End) Selected = items.Length - 1;
            else return;
            e.Handled = true;
        }

        protected override void OnGotFocus(EventArgs e)
        {
            base.OnGotFocus(e);
            Invalidate();
        }

        protected override void OnLostFocus(EventArgs e)
        {
            base.OnLostFocus(e);
            Invalidate();
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            base.OnEnabledChanged(e);
            hoverIndex = -1;
            Invalidate();
        }
    }

    // ---------------------------------------------------------------- QR box

    // 168 × 168: #fafafa rounded 12 with a 10 px quiet zone, #09090b modules
    // of a whole number of pixels each, centred. Qr == null: Line box with
    // "QR tidak tersedia".
    internal sealed class DashQrBox : DashPainted
    {
        private DashQr qr;

        public DashQrBox(float scale) : base(scale)
        {
            TabStop = false;
            SetStyle(ControlStyles.Selectable, false);
            AccessibleRole = AccessibleRole.Graphic;
            AccessibleName = "Kode QR pairing";
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Size = new Size(Px(168), Px(168));
        }

        public DashQr Qr
        {
            get { return qr; }
            set
            {
                if (SameQr(qr, value)) return;
                qr = value;
                Invalidate();
            }
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            return new Size(Px(168), Px(168));
        }

        private static bool SameQr(DashQr a, DashQr b)
        {
            if (a == null || b == null) return a == b;
            return a.Size == b.Size && a.Modules == b.Modules;
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            base.OnEnabledChanged(e);
            Invalidate();
        }

        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled;
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            if (qr == null || qr.Size <= 0)
            {
                Color line = Dim(DashTheme.Line, dimmed);
                DashPaint.Box(g, r, Px(12), line, line, 0);
                Rectangle tr = Rectangle.Inflate(r, -Px(12), -Px(12));
                TextRenderer.DrawText(g, "QR tidak tersedia", Font, tr, Dim(DashTheme.Muted, dimmed),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.WordBreak
                    | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
                return;
            }
            Color light = Dim(DashTheme.Text, dimmed);
            DashPaint.Box(g, r, Px(12), light, light, 0);

            int inner = Math.Min(r.Width, r.Height) - 2 * Px(10);
            int m = Math.Max(1, inner / qr.Size);
            int side = m * qr.Size;
            int ox = (r.Width - side) / 2, oy = (r.Height - side) / 2;
            g.SmoothingMode = SmoothingMode.None;
            using (SolidBrush b = new SolidBrush(Dim(DashTheme.Bg, dimmed)))
            {
                for (int row = 0; row < qr.Size; row++)
                {
                    int col = 0;
                    while (col < qr.Size)
                    {
                        if (!qr.Dark(row, col))
                        {
                            col++;
                            continue;
                        }
                        int start = col;
                        while (col < qr.Size && qr.Dark(row, col)) col++;
                        g.FillRectangle(b, ox + start * m, oy + row * m, (col - start) * m, m);
                    }
                }
            }
        }
    }

    // ------------------------------------------------------------------- dot

    internal static class DashDot
    {
        // Anti-aliased filled circle with top-left (x, y) and diameter d.
        public static void Draw(Graphics g, float x, float y, float d, Color c)
        {
            SmoothingMode old = g.SmoothingMode;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (SolidBrush b = new SolidBrush(c))
                g.FillEllipse(b, x, y, d, d);
            g.SmoothingMode = old;
        }
    }

    // --------------------------------------------------------------- confirm

    // Dark modal confirm: title, wrapped text, "Batal" (outline) and the
    // action (primary or danger). Enter = the focused button (the action
    // unless the user tabbed to "Batal"), Esc = Batal. Centred on owner.
    internal static class DashConfirm
    {
        public static bool Ask(IWin32Window owner, float scale, string title, string text, string actionLabel, bool danger)
        {
            using (ConfirmForm f = new ConfirmForm(scale, title ?? "", text ?? "", actionLabel ?? "OK", danger))
            {
                f.CenterOn(owner);
                return f.ShowDialog(owner) == DialogResult.OK;
            }
        }

        private sealed class ConfirmForm : Form
        {
            private const TextFormatFlags Wrap = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            private readonly float scale;
            private readonly string title, body;
            private readonly Font titleFont, bodyFont;
            private readonly DashButton cancel, action;
            private Rectangle titleRect, bodyRect;

            public ConfirmForm(float scale, string title, string body, string actionLabel, bool danger)
            {
                this.scale = scale > 0f ? scale : 1f;
                this.title = title;
                this.body = body;
                titleFont = DashTheme.Ui(12f * this.scale, true);
                bodyFont = DashTheme.Ui(10.5f * this.scale, false);

                AutoScaleMode = AutoScaleMode.None;
                FormBorderStyle = FormBorderStyle.None;
                StartPosition = FormStartPosition.Manual;
                ShowInTaskbar = false;
                ShowIcon = false;
                KeyPreview = true;
                Text = title;
                BackColor = DashTheme.Card;
                ForeColor = DashTheme.Text;
                Font = bodyFont;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                    | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

                cancel = new DashButton(this.scale, "Batal", DashButtonKind.Outline);
                action = new DashButton(this.scale, actionLabel, danger ? DashButtonKind.Danger : DashButtonKind.Primary);
                cancel.Click += delegate { DialogResult = DialogResult.Cancel; };
                action.Click += delegate { DialogResult = DialogResult.OK; };
                action.TabIndex = 0;
                cancel.TabIndex = 1;
                Controls.Add(action);
                Controls.Add(cancel);

                int pad = Px(24), width = Px(420), inner = width - 2 * pad;
                int y = pad;
                if (title.Length > 0)
                {
                    int h = TextRenderer.MeasureText(title, titleFont, new Size(inner, int.MaxValue), Wrap).Height;
                    titleRect = new Rectangle(pad, y, inner, h);
                    y += h + Px(8);
                }
                if (body.Length > 0)
                {
                    int h = TextRenderer.MeasureText(body, bodyFont, new Size(inner, int.MaxValue), Wrap).Height;
                    bodyRect = new Rectangle(pad, y, inner, h);
                    y += h;
                }
                y += Px(24);
                action.Location = new Point(width - pad - action.Width, y);
                cancel.Location = new Point(action.Left - Px(8) - cancel.Width, y);
                ClientSize = new Size(width, y + action.Height + pad);
                ActiveControl = action;
            }

            private int Px(int v)
            {
                return (int)Math.Round(v * scale);
            }

            public void CenterOn(IWin32Window owner)
            {
                Rectangle area;
                DashNative.RECT wr;
                if (owner != null && owner.Handle != IntPtr.Zero && DashNative.GetWindowRect(owner.Handle, out wr))
                    area = Rectangle.FromLTRB(wr.Left, wr.Top, wr.Right, wr.Bottom);
                else
                    area = Screen.PrimaryScreen.WorkingArea;
                Rectangle screen = Screen.FromRectangle(area).WorkingArea;
                int x = area.Left + (area.Width - Width) / 2;
                int y = area.Top + (area.Height - Height) / 2;
                x = Math.Max(screen.Left, Math.Min(x, screen.Right - Width));
                y = Math.Max(screen.Top, Math.Min(y, screen.Bottom - Height));
                Location = new Point(x, y);
            }

            protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
            {
                if (keyData == Keys.Escape)
                {
                    DialogResult = DialogResult.Cancel;
                    return true;
                }
                if (keyData == Keys.Enter)
                {
                    DialogResult = ActiveControl == cancel ? DialogResult.Cancel : DialogResult.OK;
                    return true;
                }
                return base.ProcessCmdKey(ref msg, keyData);
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                DashNative.RoundPopup(Handle, false);
            }

            protected override void OnPaintBackground(PaintEventArgs e)
            {
                // Everything is drawn in OnPaint.
            }

            protected override void OnPaint(PaintEventArgs e)
            {
                Graphics g = e.Graphics;
                g.Clear(DashTheme.Card);
                int b = DashTheme.BorderPx(scale);
                using (SolidBrush br = new SolidBrush(DashTheme.Line))
                {
                    g.FillRectangle(br, 0, 0, ClientSize.Width, b);
                    g.FillRectangle(br, 0, ClientSize.Height - b, ClientSize.Width, b);
                    g.FillRectangle(br, 0, 0, b, ClientSize.Height);
                    g.FillRectangle(br, ClientSize.Width - b, 0, b, ClientSize.Height);
                }
                if (title.Length > 0) TextRenderer.DrawText(g, title, titleFont, titleRect, DashTheme.Text, Wrap);
                if (body.Length > 0) TextRenderer.DrawText(g, body, bodyFont, bodyRect, DashTheme.Muted, Wrap);
            }
        }
    }

    // ------------------------------------------------------------------ menu

    // Small dark popup for the "⋯" button. Closes on outside click, Esc or
    // after an item is chosen (the menu closes first, then onClick runs).
    internal sealed class DashMenu : ToolStripDropDown
    {
        private readonly float scale;

        public DashMenu(float scale)
        {
            this.scale = scale > 0f ? scale : 1f;
            Renderer = new MenuRenderer(this.scale);
            LayoutStyle = ToolStripLayoutStyle.VerticalStackWithOverflow;
            BackColor = DashTheme.Card;
            ForeColor = DashTheme.Text;
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Padding = new Padding(Px(4) + DashTheme.BorderPx(this.scale));
            DropShadowEnabled = false;
            AutoClose = true;
        }

        public int Px(int v)
        {
            return (int)Math.Round(v * scale);
        }

        public void Add(string label, bool danger, Action onClick)
        {
            ToolStripButton item = new ToolStripButton(label ?? "");
            item.AutoSize = false;
            item.Font = Font;
            item.ForeColor = danger ? DashTheme.Red : DashTheme.Text;
            item.TextAlign = ContentAlignment.MiddleLeft;
            item.DisplayStyle = ToolStripItemDisplayStyle.Text;
            item.Margin = Padding.Empty;
            item.Click += delegate
            {
                Close(ToolStripDropDownCloseReason.ItemClicked);
                if (onClick != null) onClick();
            };
            Items.Add(item);
            int w = Px(128);
            foreach (ToolStripItem it in Items) w = Math.Max(w, DashPaint.TextWidth(it.Text, Font) + 2 * Px(12));
            foreach (ToolStripItem it in Items) it.Size = new Size(w, Px(32));
        }

        // Opens under `anchor`, right edges aligned, 4 px gap.
        public void ShowBelow(Control anchor)
        {
            Size s = GetPreferredSize(Size.Empty);
            Show(anchor, new Point(anchor.Width - s.Width, anchor.Height + Px(4)));
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            DashNative.RoundPopup(Handle, true);
        }

        private sealed class MenuRenderer : ToolStripRenderer
        {
            private readonly float scale;

            public MenuRenderer(float scale)
            {
                this.scale = scale;
            }

            private int Px(int v)
            {
                return (int)Math.Round(v * scale);
            }

            protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
            {
                e.Graphics.Clear(DashTheme.Card);
            }

            protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
            {
                Size s = e.ToolStrip.Size;
                int b = DashTheme.BorderPx(scale);
                using (SolidBrush br = new SolidBrush(DashTheme.Line))
                {
                    e.Graphics.FillRectangle(br, 0, 0, s.Width, b);
                    e.Graphics.FillRectangle(br, 0, s.Height - b, s.Width, b);
                    e.Graphics.FillRectangle(br, 0, 0, b, s.Height);
                    e.Graphics.FillRectangle(br, s.Width - b, 0, b, s.Height);
                }
            }

            protected override void OnRenderButtonBackground(ToolStripItemRenderEventArgs e)
            {
                ToolStripItem it = e.Item;
                if (!it.Selected && !it.Pressed) return;
                Graphics g = e.Graphics;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.Half;
                DashPaint.Box(g, new Rectangle(Point.Empty, it.Size), Px(6), DashTheme.HoverOutline, DashTheme.HoverOutline, 0);
            }

            protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
            {
                Rectangle r = new Rectangle(Point.Empty, e.Item.Size);
                r.Inflate(-Px(12), 0);
                TextRenderer.DrawText(e.Graphics, e.Item.Text, e.Item.Font, r, e.Item.ForeColor, DashPaint.OneLine);
            }
        }
    }

    // ---------------------------------------------------------------- native

    internal static class DashNative
    {
        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left, Top, Right, Bottom; }

        [DllImport("user32.dll")]
        public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        private const int DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWA_BORDER_COLOR = 34;
        private const int DWMWCP_ROUND = 2, DWMWCP_ROUNDSMALL = 3;

        // Windows 11: rounded popup corners with a Line-coloured DWM border
        // (the painted 1 px border stays for Windows 10, which ignores this).
        public static void RoundPopup(IntPtr hwnd, bool small)
        {
            try
            {
                int corner = small ? DWMWCP_ROUNDSMALL : DWMWCP_ROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, 4);
                Color c = DashTheme.Line;
                int colorref = c.R | (c.G << 8) | (c.B << 16);
                DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref colorref, 4);
            }
            catch
            {
            }
        }
    }
}
