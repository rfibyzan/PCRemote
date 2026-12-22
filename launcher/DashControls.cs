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

    // Rounded card: Card fill, radius 16, no border. Children inherit
    // BackColor = Card. Default Padding 24.
    internal sealed class DashCard : Panel
    {
        private readonly float scale;

        public DashCard(float scale)
        {
            this.scale = scale > 0f ? scale : 1f;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            DoubleBuffered = true;
            BackColor = DashTheme.Card;
            Padding = new Padding(Px(24));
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
            DashPaint.Box(g, new Rectangle(Point.Empty, ClientSize), Px(16), BackColor, BackColor, 0);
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
        public static void Box(Graphics g, RectangleF r, float radius, Color fill, Color border, int borderPx)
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
            // Light line outside, dark line inside: one of the two stands out
            // on every fill, the white button included.
            float w = Math.Max(2f, (float)Math.Round(2f * scale));
            RingLine(g, r, radius, w / 2f, w, DashTheme.Focus);
            RingLine(g, r, radius, w * 1.5f, w, DashTheme.Bg);
        }

        private static void RingLine(Graphics g, Rectangle r, float radius, float inset, float w, Color c)
        {
            RectangleF rf = new RectangleF(r.X + inset, r.Y + inset, r.Width - 2 * inset, r.Height - 2 * inset);
            if (rf.Width <= 0 || rf.Height <= 0) return;
            using (GraphicsPath p = DashTheme.Round(rf, Math.Max(0f, radius - inset)))
            using (Pen pen = new Pen(c, w))
                g.DrawPath(pen, p);
        }

        // Text that just changed: the old one leaves upward, the new one comes
        // in from below (SwapPx each way), both fading against `back`. t runs
        // 0..1; at 1 it is plain text. Reduced motion: fade only.
        public static void SwapText(Graphics g, string old, string now, float t, Font font, Rectangle r, Color fg, Color back, TextFormatFlags flags, float scale)
        {
            if (t >= 1f)
            {
                TextRenderer.DrawText(g, now, font, r, fg, flags);
                return;
            }
            bool leaving = t < 0.5f;
            float shown = leaving ? 1f - 2f * t : 2f * t - 1f;
            int dy = DashMotion.Reduced ? 0 : (int)Math.Round((1f - shown) * DashMotion.SwapPx * scale);
            r.Offset(0, leaving ? -dy : dy);
            TextRenderer.DrawText(g, leaving ? old : now, font, r, DashTheme.Mix(back, fg, shown), flags);
        }

        // TextRenderer.MeasureText without a Graphics adds 8 px of padding even
        // with NoPadding, so every measurement goes through this one.
        private static readonly Graphics ruler = Graphics.FromImage(new Bitmap(1, 1));

        public static Size Measure(string text, Font font, int width, TextFormatFlags flags)
        {
            return TextRenderer.MeasureText(ruler, text, font, new Size(width, int.MaxValue), flags);
        }

        // 1 px spare, so a text drawn in exactly this width never gets "…".
        public static int TextWidth(string text, Font font)
        {
            if (string.IsNullOrEmpty(text)) return 0;
            return Measure(text, font, int.MaxValue, TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding).Width + 1;
        }
    }

    // Base for the painted controls: scale, Px, double-buffered OnPaint on
    // an opaque background (BackColor, which is the parent's unless set), and
    // the tweens a control may own.
    internal abstract class DashPainted : Control, IDashAnimated
    {
        protected readonly float scale;
        private readonly System.Collections.Generic.List<DashTween> tweens = new System.Collections.Generic.List<DashTween>();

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

        protected DashTween NewTween(double v)
        {
            DashTween t = new DashTween(v);
            tweens.Add(t);
            return t;
        }

        // A control nobody can see yet takes its new look at once.
        protected void Go(DashTween t, double v, int ms, bool moves)
        {
            if (IsHandleCreated && Visible) DashMotion.Aim(t, v, ms, moves);
            else t.Jump(v);
            if (t.Running) DashMotion.Run(this);
            Invalidate();
        }

        public virtual bool StepMotion(long now)
        {
            if (IsDisposed) return false;
            bool more = false;
            foreach (DashTween t in tweens) more |= t.Step(now);
            Invalidate();
            return more;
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
        protected readonly DashTween hoverT, pressT;
        private bool spaceDown;

        protected DashPressable(float scale) : base(scale)
        {
            hoverT = NewTween(0);
            pressT = NewTween(0);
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

        // The same for a screen reader or a click on the control's label.
        public void Press()
        {
            if (CanPress) Activate();
        }

        // Extra accessibility state, e.g. Checked.
        protected virtual AccessibleStates ExtraState
        {
            get { return AccessibleStates.None; }
        }

        protected override AccessibleObject CreateAccessibilityInstance()
        {
            return new Accessible(this);
        }

        // Without this a screen reader reads the name but cannot press.
        private sealed class Accessible : ControlAccessibleObject
        {
            private readonly DashPressable owner;

            public Accessible(DashPressable owner) : base(owner)
            {
                this.owner = owner;
            }

            public override AccessibleStates State
            {
                get { return base.State | owner.ExtraState; }
            }

            public override string DefaultAction
            {
                get { return DashLang.T("Tekan"); }
            }

            public override void DoDefaultAction()
            {
                owner.Press();
            }
        }

        private void SetHover(bool on)
        {
            if (hover == on) return;
            hover = on;
            Go(hoverT, on ? 1 : 0, DashMotion.HoverMs, false);
        }

        private void SetPressed(bool on)
        {
            if (pressed == on) return;
            pressed = on;
            Go(pressT, on ? 1 : 0, DashMotion.PressMs, false);
        }

        protected void Release()
        {
            SetPressed(false);
        }

        // The control's box, shrunk around its centre while pressed.
        protected RectangleF PressedBox(Rectangle r)
        {
            float k = DashMotion.Reduced ? 0f : (1f - DashMotion.PressScale) / 2f * pressT.Value;
            return new RectangleF(r.X + r.Width * k, r.Y + r.Height * k, r.Width * (1f - 2f * k), r.Height * (1f - 2f * k));
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            base.OnMouseEnter(e);
            SetHover(true);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            SetHover(false);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left || !CanPress) return;
            SetPressed(true);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            SetHover(ClientRectangle.Contains(e.Location));
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left || !pressed) return;
            SetPressed(false);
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
                SetPressed(true);
            }
        }

        protected override void OnKeyUp(KeyEventArgs e)
        {
            base.OnKeyUp(e);
            if (e.KeyCode != Keys.Space || !spaceDown) return;
            e.Handled = true;
            spaceDown = false;
            SetPressed(false);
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
            SetPressed(false);
            Invalidate();
        }

        protected override void OnEnabledChanged(EventArgs e)
        {
            base.OnEnabledChanged(e);
            spaceDown = false;
            SetHover(false);
            SetPressed(false);
            Invalidate();
        }
    }

    // Reads a short result aloud for screen reader users: the text that
    // changed is not where their focus is. Needs .NET 4.7.1; older ones skip it.
    internal static class DashSpeech
    {
        public static void Say(Control from, string text)
        {
            try
            {
                Raise(from, text);
            }
            catch (Exception)
            {
            }
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static void Raise(Control from, string text)
        {
            from.AccessibilityObject.RaiseAutomationNotification(
                System.Windows.Forms.Automation.AutomationNotificationKind.ActionCompleted,
                System.Windows.Forms.Automation.AutomationNotificationProcessing.MostRecent, text);
        }
    }

    // ----------------------------------------------------------------- icons

    internal enum DashIcon { None, Copy, Check, More, Download, Alert }

    internal static class DashIcons
    {
        // Line icon in a box of `size` px centred on (cx, cy), drawn at
        // `zoom` of that size. Strokes are 1.6 px at 16 px, next to 14 px text.
        public static void Draw(Graphics g, DashIcon icon, float cx, float cy, float size, float zoom, Color c)
        {
            if (icon == DashIcon.None || zoom <= 0f) return;
            GraphicsState saved = g.Save();
            float s = size / 20f * zoom;
            g.TranslateTransform(cx, cy);
            g.ScaleTransform(s, s);
            g.TranslateTransform(-10f, -10f);
            using (Pen pen = new Pen(c, 2f))
            using (SolidBrush b = new SolidBrush(c))
            {
                pen.StartCap = pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                switch (icon)
                {
                    case DashIcon.Copy:
                        using (GraphicsPath p = DashTheme.Round(new RectangleF(7.5f, 7.5f, 10f, 10f), 2f)) g.DrawPath(pen, p);
                        g.DrawLines(pen, new PointF[] { new PointF(4.5f, 12.5f), new PointF(2.5f, 12.5f), new PointF(2.5f, 2.5f), new PointF(12.5f, 2.5f), new PointF(12.5f, 4.5f) });
                        break;
                    case DashIcon.Check:
                        g.DrawLines(pen, new PointF[] { new PointF(3.5f, 10.5f), new PointF(8f, 15f), new PointF(16.5f, 5.5f) });
                        break;
                    case DashIcon.More:
                        for (int i = 0; i < 3; i++) g.FillEllipse(b, 2.4f + i * 6f, 8.4f, 3.2f, 3.2f);
                        break;
                    case DashIcon.Download:
                        g.DrawLine(pen, 10f, 2.5f, 10f, 12.5f);
                        g.DrawLines(pen, new PointF[] { new PointF(6f, 8.5f), new PointF(10f, 12.5f), new PointF(14f, 8.5f) });
                        g.DrawLines(pen, new PointF[] { new PointF(3f, 13f), new PointF(3f, 17f), new PointF(17f, 17f), new PointF(17f, 13f) });
                        break;
                    case DashIcon.Alert:
                        g.DrawEllipse(pen, 2f, 2f, 16f, 16f);
                        g.DrawLine(pen, 10f, 6f, 10f, 10.5f);
                        g.FillEllipse(b, 8.8f, 12.6f, 2.4f, 2.4f);
                        break;
                }
            }
            g.Restore(saved);
        }

        // One icon turning into another in the same place.
        public static void Swap(Graphics g, DashIcon old, DashIcon now, float t, float cx, float cy, float size, Color c, Color back)
        {
            if (t >= 1f)
            {
                Draw(g, now, cx, cy, size, 1f, c);
                return;
            }
            bool still = DashMotion.Reduced;
            float from = DashMotion.IconFrom;
            Draw(g, old, cx, cy, size, still ? 1f : 1f - (1f - from) * t, DashTheme.Mix(c, back, t));
            Draw(g, now, cx, cy, size, still ? 1f : from + (1f - from) * t, Color.FromArgb((int)(255 * t), c));
        }
    }

    // ---------------------------------------------------------------- button

    // Normal: raised neutral, the default for every action on a card.
    // Primary: white, at most one per view. Danger: red fill, only for the one
    // action that cannot be undone. Quiet: like Normal with red text, red fill
    // on hover, for "Blokir" in a list row. Success: a short "done" state on the same button
    // ("Tersalin"), so focus stays put.
    internal enum DashButtonKind { Normal, Primary, Danger, Quiet, Success }

    // Height 36, radius 8, width = icon + text + padding (AutoWidth, on by
    // default; set AutoWidth = false to keep a fixed Width). Click fires on
    // mouse up inside, Enter or Space. Disabled or Busy: drawn at 50 %, no
    // clicks (Busy keeps the button focusable so focus does not jump away).
    internal sealed class DashButton : DashPressable
    {
        private static readonly Color PressNormal = Color.FromArgb(82, 82, 91);    // #52525b
        private static readonly Color PressPrimary = Color.FromArgb(212, 212, 216); // #d4d4d8
        private static readonly Color PressDanger = Color.FromArgb(185, 28, 28);    // #b91c1c

        private readonly DashTween swapT, widthT;
        private DashButtonKind kind;
        private DashIcon icon, oldIcon;
        private string oldText = "", reserve = "";
        private bool busy;
        private bool autoWidth = true;

        public DashButton(float scale) : this(scale, "", DashButtonKind.Normal)
        {
        }

        public DashButton(float scale, string text, DashButtonKind kind) : base(scale)
        {
            this.kind = kind;
            swapT = NewTween(1);
            widthT = NewTween(0);
            AccessibleRole = AccessibleRole.PushButton;
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Height = Px(36);
            Text = text ?? "";
            swapT.Jump(1);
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

        // Icon before the text, or alone when there is no text.
        public DashIcon Icon
        {
            get { return icon; }
            set
            {
                if (icon == value) return;
                oldIcon = icon;
                icon = value;
                Fit();
                Invalidate();
            }
        }

        // The longest text this button will show ("Memulai ulang…"): its width
        // is kept free, so the text beside it does not reflow.
        public string Reserve
        {
            get { return reserve; }
            set
            {
                reserve = value ?? "";
                Fit();
            }
        }

        // True = a new text resizes the button smoothly, to the right. Only for
        // a button with nothing on that side; others are laid out again by the
        // page and need their final width at once.
        public bool Grows;

        // New text (and icon and look) at once, with one swap animation.
        public void Change(string text, DashIcon nextIcon, DashButtonKind nextKind)
        {
            Kind = nextKind;
            Icon = nextIcon;
            Text = text ?? "";
        }

        public bool Busy
        {
            get { return busy; }
            set
            {
                if (busy == value) return;
                busy = value;
                Release();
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

        // An icon looks heavier than a letter: 2 px less padding on its side.
        private int LeadPad
        {
            get { return icon != DashIcon.None ? Px(14) : Px(16); }
        }

        private int IconSpace
        {
            get { return icon != DashIcon.None ? Px(16) + Px(8) : 0; }
        }

        public int PreferredWidth
        {
            get { return LeadPad + IconSpace + Math.Max(DashPaint.TextWidth(Text, Font), DashPaint.TextWidth(reserve, Font)) + Px(16); }
        }

        public override Size GetPreferredSize(Size proposedSize)
        {
            return new Size(PreferredWidth, Px(36));
        }

        protected override bool CanPress
        {
            get { return Enabled && !busy; }
        }

        protected override AccessibleStates ExtraState
        {
            get { return busy ? AccessibleStates.Busy : AccessibleStates.None; }
        }

        protected override void Activate()
        {
            OnClick(EventArgs.Empty);
        }

        private string lastText = "";

        protected override void OnTextChanged(EventArgs e)
        {
            base.OnTextChanged(e);
            oldText = lastText;
            lastText = Text;
            swapT.Jump(0);
            Go(swapT, 1, DashMotion.SwapMs, false);
            Fit();
        }

        protected override void OnFontChanged(EventArgs e)
        {
            base.OnFontChanged(e);
            Fit();
            Invalidate();
        }

        private void Fit()
        {
            if (!autoWidth || widthT == null) return;
            int w = PreferredWidth;
            if (!widthT.Running) widthT.Jump(Width);
            if (Grows) Go(widthT, w, DashMotion.MoveMs, true);
            else widthT.Jump(w);
            if (!widthT.Running) Width = w;
        }

        public override bool StepMotion(long now)
        {
            bool more = base.StepMotion(now);
            if (autoWidth && !IsDisposed) Width = widthT.Running ? (int)Math.Round(widthT.Value) : PreferredWidth;
            return more;
        }

        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled || busy;
            Color rest, over, down, fg = DashTheme.Text;
            switch (kind)
            {
                case DashButtonKind.Primary:
                    rest = DashTheme.Primary;
                    over = DashTheme.HoverPrimary;
                    down = PressPrimary;
                    fg = DashTheme.OnPrimary;
                    break;
                case DashButtonKind.Success:
                    rest = over = down = DashTheme.Blend(DashTheme.Green, BackColor, 0.14f);
                    fg = DashTheme.Green;
                    break;
                case DashButtonKind.Danger:
                    rest = DashTheme.DangerBg;
                    over = DashTheme.HoverDanger;
                    down = PressDanger;
                    break;
                default:
                    rest = DashTheme.Raised;
                    over = DashTheme.Hi;
                    down = PressNormal;
                    if (kind == DashButtonKind.Quiet)
                    {
                        // Red text on the lighter hover grey would be 3.8:1.
                        over = DashTheme.DangerBg;
                        down = PressDanger;
                        fg = DashTheme.Mix(DashTheme.DangerText, DashTheme.Text, Math.Max(hoverT.Value, pressT.Value));
                    }
                    break;
            }
            Color fill = Dim(DashTheme.Mix(DashTheme.Mix(rest, over, hoverT.Value), down, pressT.Value), dimmed);
            fg = Dim(fg, dimmed);
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            DashPaint.Box(g, PressedBox(r), Px(8), fill, fill, 0);
            if (ShowRing) DashPaint.Ring(g, r, Px(8), scale);

            float size = Px(16), cy = r.Height / 2f;
            float t = swapT.Value;
            bool iconMoves = oldIcon != icon && oldIcon != DashIcon.None;
            if (icon != DashIcon.None)
            {
                float cx = Text.Length > 0 ? LeadPad + size / 2f : r.Width / 2f;
                if (iconMoves) DashIcons.Swap(g, oldIcon, icon, t, cx, cy, size, fg, fill);
                else DashIcons.Draw(g, icon, cx, cy, size, 1f, fg);
            }
            if (Text.Length == 0) return;
            int left = icon != DashIcon.None ? LeadPad + IconSpace : Px(8);
            Rectangle tr = Rectangle.FromLTRB(left, 0, r.Width - Px(8), r.Height);
            TextFormatFlags align = icon != DashIcon.None ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter;
            DashPaint.SwapText(g, oldText, Text, t, Font, tr, fg, fill, DashPaint.OneLine | align, scale);
        }
    }

    // ---------------------------------------------------------------- switch

    // 44 × 24 pill. Off: dark track with a Dim outline (3:1 on the card), Text
    // knob. On: Primary track, OnPrimary knob. The knob travels, the colours
    // fade. CheckedChanged fires only when the user toggles it.
    internal sealed class DashSwitch : DashPressable
    {
        private readonly DashTween onT;
        private bool on, busy;

        public event EventHandler CheckedChanged;

        public DashSwitch(float scale) : base(scale)
        {
            onT = NewTween(0);
            AccessibleRole = AccessibleRole.CheckButton;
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
                Go(onT, on ? 1 : 0, DashMotion.MoveMs, true);
                if (IsHandleCreated) AccessibilityNotifyClients(AccessibleEvents.StateChange, -1);
            }
        }

        // Waiting for the agent: dimmed, no clicks, but still focusable, so
        // keyboard focus does not jump to the next control.
        public bool Busy
        {
            get { return busy; }
            set
            {
                busy = value;
                Cursor = busy ? Cursors.Default : Cursors.Hand;
                Invalidate();
            }
        }

        protected override bool CanPress
        {
            get { return Enabled && !busy; }
        }

        protected override AccessibleStates ExtraState
        {
            get { return (on ? AccessibleStates.Checked : AccessibleStates.None) | (busy ? AccessibleStates.Busy : AccessibleStates.None); }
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
            bool dimmed = !Enabled || busy;
            float t = onT.Value;
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            Color off = DashTheme.Mix(DashTheme.Raised, DashTheme.Hi, hoverT.Value);
            Color full = DashTheme.Mix(DashTheme.Primary, DashTheme.HoverPrimary, hoverT.Value);
            Color track = Dim(DashTheme.Mix(off, full, t), dimmed);
            Color edge = Dim(DashTheme.Mix(DashTheme.Dim, full, t), dimmed);
            DashPaint.Box(g, r, r.Height / 2f, track, edge, DashTheme.BorderPx(scale));
            if (ShowRing) DashPaint.Ring(g, Rectangle.Inflate(r, 0, 0), r.Height / 2f, scale);

            float inset = Px(4);
            float d = r.Height - 2 * inset;
            float x = inset + (r.Width - 2 * inset - d) * t;
            using (SolidBrush b = new SolidBrush(Dim(DashTheme.Mix(DashTheme.Text, DashTheme.OnPrimary, t), dimmed)))
                g.FillEllipse(b, x, inset, d, d);
        }
    }

    // ------------------------------------------------------------------ tabs

    // Segmented tabs: Bg track (radius 12, 4 px inset), Raised pill (radius 8)
    // that slides to the selected segment, others Muted (Text on hover).
    // Height 40, width fits the items (segment = text + 2 × 12). Click or
    // Left/Right/Home/End selects. SelectedChanged fires whenever Selected
    // changes value (user or code).
    internal sealed class DashTabs : DashPainted
    {
        private string[] items = new string[0];
        private int selected;
        private int hoverIndex = -1;
        private readonly DashTween pillX, pillW;

        public event EventHandler SelectedChanged;

        // One of several values (a radio group), not pages of content.
        public bool Choice;

        public DashTabs(float scale) : base(scale)
        {
            pillX = NewTween(0);
            pillW = NewTween(0);
            SetStyle(ControlStyles.Selectable, true);
            TabStop = true;
            Cursor = Cursors.Hand;
            AccessibleRole = AccessibleRole.PageTabList;
            Font = DashTheme.Ui(10.5f * this.scale, false);
            Height = Px(40);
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
                MovePill(true);
                if (IsHandleCreated) AccessibilityNotifyClients(AccessibleEvents.Selection, v);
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
            return new Size(PreferredWidth, Px(40));
        }

        private void MovePill(bool slide)
        {
            if (selected >= items.Length) return;
            Rectangle s = Segment(selected);
            if (slide)
            {
                Go(pillX, s.X, DashMotion.MoveMs, true);
                Go(pillW, s.Width, DashMotion.MoveMs, true);
            }
            else
            {
                pillX.Jump(s.X);
                pillW.Jump(s.Width);
                Invalidate();
            }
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
            MovePill(false);
        }

        protected override void OnFontChanged(EventArgs e)
        {
            base.OnFontChanged(e);
            Fit();
            Invalidate();
        }

        protected override AccessibleObject CreateAccessibilityInstance()
        {
            return new Accessible(this);
        }

        // One painted control, but a tab list with tabs for a screen reader.
        private sealed class Accessible : ControlAccessibleObject
        {
            private readonly DashTabs owner;

            public Accessible(DashTabs owner) : base(owner)
            {
                this.owner = owner;
            }

            public override int GetChildCount()
            {
                return owner.items.Length;
            }

            public override AccessibleObject GetChild(int index)
            {
                return index >= 0 && index < owner.items.Length ? new Tab(owner, index) : null;
            }

            public override AccessibleObject GetSelected()
            {
                return GetChild(owner.selected);
            }

            public override AccessibleRole Role
            {
                get { return owner.Choice ? AccessibleRole.Grouping : AccessibleRole.PageTabList; }
            }
        }

        private sealed class Tab : AccessibleObject
        {
            private readonly DashTabs owner;
            private readonly int index;

            public Tab(DashTabs owner, int index)
            {
                this.owner = owner;
                this.index = index;
            }

            public override string Name
            {
                get { return owner.items[index]; }
            }

            public override AccessibleRole Role
            {
                get { return owner.Choice ? AccessibleRole.RadioButton : AccessibleRole.PageTab; }
            }

            public override AccessibleObject Parent
            {
                get { return owner.AccessibilityObject; }
            }

            public override Rectangle Bounds
            {
                get { return owner.RectangleToScreen(owner.Segment(index)); }
            }

            public override AccessibleStates State
            {
                get
                {
                    if (owner.selected != index) return AccessibleStates.Selectable;
                    return AccessibleStates.Selectable | AccessibleStates.Selected | (owner.Choice ? AccessibleStates.Checked : AccessibleStates.None);
                }
            }

            public override string DefaultAction
            {
                get { return DashLang.T("Pilih"); }
            }

            public override void DoDefaultAction()
            {
                owner.Selected = index;
            }
        }

        protected override void Draw(Graphics g)
        {
            bool dimmed = !Enabled;
            Rectangle r = new Rectangle(Point.Empty, ClientSize);
            Color track = Dim(DashTheme.Bg, dimmed);
            DashPaint.Box(g, r, Px(12), track, track, 0);
            if (items.Length > 0)
            {
                RectangleF pill = new RectangleF(pillX.Value, Px(4), pillW.Value, Height - 2 * Px(4));
                Color bg = Dim(DashTheme.Raised, dimmed);
                DashPaint.Box(g, pill, Px(8), bg, bg, 0);
                if (Focused && ShowFocusCues) DashPaint.Ring(g, Segment(selected), Px(8), scale);
            }
            for (int i = 0; i < items.Length; i++)
            {
                Rectangle s = Segment(i);
                bool sel = i == selected;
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
    // of a whole number of pixels each, centred. Qr == null: Raised box that
    // points to the code beside it.
    internal sealed class DashQrBox : DashPainted
    {
        private DashQr qr;

        public DashQrBox(float scale) : base(scale)
        {
            TabStop = false;
            SetStyle(ControlStyles.Selectable, false);
            AccessibleRole = AccessibleRole.Graphic;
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
                Color line = Dim(DashTheme.Raised, dimmed);
                DashPaint.Box(g, r, Px(12), line, line, 0);
                Rectangle tr = Rectangle.Inflate(r, -Px(12), -Px(12));
                TextRenderer.DrawText(g, DashLang.T("QR belum tersedia. Ketik kode pairing di HP."), Font, tr, Dim(DashTheme.Muted, dimmed),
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

    // Dark modal confirm over a dimmed owner: title, wrapped text, "Batal" and
    // the action (primary or danger). Enter = the focused button, which is
    // "Batal" at first when the action destroys something. Esc = Batal. Centred on owner. Rises
    // RisePx while it fades in; reduced motion: fade only.
    internal static class DashConfirm
    {
        public static bool Ask(IWin32Window owner, float scale, string title, string text, string actionLabel, bool danger)
        {
            using (Scrim dim = new Scrim(owner))
            using (ConfirmForm f = new ConfirmForm(scale, title ?? "", text ?? "", actionLabel ?? "OK", danger, dim))
            {
                f.CenterOn(owner);
                return f.ShowDialog(owner) == DialogResult.OK;
            }
        }

        // Black layer over the owner window. Never takes focus or clicks: the
        // owner under it is disabled by ShowDialog anyway.
        private sealed class Scrim : Form
        {
            private const double Full = 0.55;

            public Scrim(IWin32Window owner)
            {
                Form top = owner as Form;
                AutoScaleMode = AutoScaleMode.None;
                FormBorderStyle = FormBorderStyle.None;
                StartPosition = FormStartPosition.Manual;
                ShowInTaskbar = false;
                BackColor = Color.Black;
                Opacity = 0;
                if (top == null || !top.Visible) return;
                Bounds = top.RectangleToScreen(top.ClientRectangle);
                Show(top);
            }

            public void Fade(double t)
            {
                if (Visible) Opacity = Full * t;
            }

            protected override bool ShowWithoutActivation
            {
                get { return true; }
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                DashNative.RoundPopup(Handle, false, Color.Black);
            }
        }

        private sealed class ConfirmForm : Form, IDashAnimated
        {
            private const TextFormatFlags Wrap = TextFormatFlags.WordBreak | TextFormatFlags.TextBoxControl
                | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;

            private readonly float scale;
            private readonly string title, body;
            private readonly Font titleFont, bodyFont;
            private readonly DashButton cancel, action;
            private readonly Scrim dim;
            private readonly DashTween openT = new DashTween(0);
            private Rectangle titleRect, bodyRect;
            private int restTop;
            private bool closing;
            private DialogResult result;

            public ConfirmForm(float scale, string title, string body, string actionLabel, bool danger, Scrim dim)
            {
                this.dim = dim;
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
                AccessibleRole = AccessibleRole.Dialog;
                AccessibleDescription = body;
                Opacity = 0;
                BackColor = DashTheme.Card;
                ForeColor = DashTheme.Text;
                Font = bodyFont;
                SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint
                    | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

                cancel = new DashButton(this.scale, DashLang.T("Batal"), DashButtonKind.Normal);
                action = new DashButton(this.scale, actionLabel, danger ? DashButtonKind.Danger : DashButtonKind.Primary);
                cancel.Click += delegate { Finish(DialogResult.Cancel); };
                action.Click += delegate { Finish(DialogResult.OK); };
                cancel.TabIndex = 0;
                action.TabIndex = 1;
                Controls.Add(cancel);
                Controls.Add(action);

                int pad = Px(24), width = Px(420), inner = width - 2 * pad;
                int y = pad;
                if (title.Length > 0)
                {
                    int h = DashPaint.Measure(title, titleFont, inner, Wrap).Height;
                    titleRect = new Rectangle(pad, y, inner, h);
                    y += h + Px(8);
                }
                if (body.Length > 0)
                {
                    int h = DashPaint.Measure(body, bodyFont, inner, Wrap).Height;
                    bodyRect = new Rectangle(pad, y, inner, h);
                    y += h;
                }
                y += Px(24);
                action.Location = new Point(width - pad - action.Width, y);
                cancel.Location = new Point(action.Left - Px(8) - cancel.Width, y);
                ClientSize = new Size(width, y + action.Height + pad);
                ActiveControl = danger ? cancel : action;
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
                restTop = y;
            }

            protected override void OnShown(EventArgs e)
            {
                base.OnShown(e);
                Animate(1, DashMotion.OpenMs);
            }

            // Fades out first; the dialog result (which closes the window)
            // follows. A second Enter or click while closing changes nothing.
            private void Finish(DialogResult r)
            {
                if (closing) return;
                closing = true;
                result = r;
                Animate(0, DashMotion.CloseMs);
            }

            private void Animate(double v, int ms)
            {
                DashMotion.Aim(openT, v, ms, false);
                Place();
                if (openT.Running) DashMotion.Run(this);
                else if (closing) DialogResult = result;
            }

            private void Place()
            {
                float t = openT.Value;
                Opacity = t;
                dim.Fade(t);
                if (!DashMotion.Reduced) Top = restTop + (int)Math.Round((1f - t) * Px(DashMotion.RisePx));
            }

            public bool StepMotion(long now)
            {
                if (IsDisposed) return false;
                bool more = openT.Step(now);
                Place();
                if (!more && closing) DialogResult = result;
                return more;
            }

            // Closed some other way (Alt+F4, Windows shutting down).
            protected override void OnFormClosed(FormClosedEventArgs e)
            {
                closing = true;
                openT.Jump(0);
                dim.Fade(0);
                base.OnFormClosed(e);
            }

            protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
            {
                if (keyData == Keys.Escape)
                {
                    Finish(DialogResult.Cancel);
                    return true;
                }
                if (keyData == Keys.Enter)
                {
                    Finish(ActiveControl == cancel ? DialogResult.Cancel : DialogResult.OK);
                    return true;
                }
                return base.ProcessCmdKey(ref msg, keyData);
            }

            protected override void OnHandleCreated(EventArgs e)
            {
                base.OnHandleCreated(e);
                DashNative.RoundPopup(Handle, false, DashTheme.Hi);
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
                using (SolidBrush br = new SolidBrush(DashTheme.Hi))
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
    // Opening fades in while it drops SwapPx away from the button; closing is
    // instant, because a dialog or the page is what the user wants next.
    internal sealed class DashMenu : ToolStripDropDown, IDashAnimated
    {
        private readonly float scale;
        private readonly DashTween openT = new DashTween(1);
        private int restTop;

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
            item.ForeColor = danger ? DashTheme.DangerText : DashTheme.Text;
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
            openT.Jump(0);
            Opacity = 0;
            Show(anchor, new Point(anchor.Width - s.Width, anchor.Height + Px(4)));
            restTop = Top;
            DashMotion.Aim(openT, 1, DashMotion.OpenMs, false);
            StepMotion(DashMotion.Clock());
            if (openT.Running) DashMotion.Run(this);
        }

        public bool StepMotion(long now)
        {
            if (IsDisposed) return false;
            bool more = openT.Step(now) && Visible;
            Opacity = Visible ? openT.Value : 1;
            if (Visible && !DashMotion.Reduced) Top = restTop - (int)Math.Round((1f - openT.Value) * Px(DashMotion.SwapPx));
            return more;
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            DashNative.RoundPopup(Handle, true, DashTheme.Hi);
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
                using (SolidBrush br = new SolidBrush(DashTheme.Hi))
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
                DashPaint.Box(g, new Rectangle(Point.Empty, it.Size), Px(6), DashTheme.Raised, DashTheme.Raised, 0);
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

        // Windows 11: rounded popup corners with a DWM border in `c` (the
        // painted 1 px border stays for Windows 10, which ignores this).
        public static void RoundPopup(IntPtr hwnd, bool small, Color c)
        {
            try
            {
                int corner = small ? DWMWCP_ROUNDSMALL : DWMWCP_ROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, 4);
                int colorref = c.R | (c.G << 8) | (c.B << 16);
                DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref colorref, 4);
            }
            catch
            {
            }
        }
    }
}
