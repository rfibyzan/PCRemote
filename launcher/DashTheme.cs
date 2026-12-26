// DashTheme.cs: colours, fonts and shape helpers for the native dashboard
// (NativeDash.cs, DashControls.cs). Same shadcn zinc dark tokens as the phone
// app and the HTML dashboard in runtime/agent-rs/assets/dashboard.html.
//
// Fonts are sized in device pixels, not points, so a control looks the same
// on screen and in Control.DrawToBitmap at any scale: Ui(pt, ...) returns a
// font of `pt` points as they measure at 96 DPI (pt * 96 / 72 px). Callers
// pass the size already multiplied by their scale, e.g. Ui(10.5f * scale, false).

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;

namespace PCRemote
{
    internal static class DashTheme
    {
        public static readonly Color Bg = Color.FromArgb(9, 9, 11);              // #09090b
        // Surfaces, darkest to lightest: page, card, button on a card, hovered
        // button. Cards are told apart by their fill, so they have no border.
        public static readonly Color Card = Color.FromArgb(24, 24, 27);          // #18181b
        public static readonly Color Raised = Color.FromArgb(39, 39, 42);        // #27272a
        public static readonly Color Hi = Color.FromArgb(63, 63, 70);            // #3f3f46
        public static readonly Color Line = Color.FromArgb(39, 39, 42);          // #27272a, dividers
        public static readonly Color Text = Color.FromArgb(250, 250, 250);       // #fafafa
        public static readonly Color Muted = Color.FromArgb(161, 161, 170);      // #a1a1aa
        public static readonly Color Dim = Color.FromArgb(113, 113, 122);        // #71717a
        public static readonly Color Primary = Color.FromArgb(250, 250, 250);    // #fafafa
        public static readonly Color OnPrimary = Color.FromArgb(24, 24, 27);     // #18181b
        public static readonly Color Green = Color.FromArgb(34, 197, 94);        // #22c55e
        public static readonly Color Yellow = Color.FromArgb(250, 204, 21);      // #facc15
        public static readonly Color Red = Color.FromArgb(239, 68, 68);          // #ef4444
        public static readonly Color DangerText = Color.FromArgb(248, 113, 113); // #f87171, red text on a card
        public static readonly Color DangerBg = Color.FromArgb(127, 29, 29);     // #7f1d1d
        public static readonly Color HoverPrimary = Color.FromArgb(228, 228, 231); // #e4e4e7
        public static readonly Color HoverDanger = Color.FromArgb(153, 27, 27);  // #991b1b
        public static readonly Color Focus = Color.FromArgb(250, 250, 250);      // #fafafa, outer line of the focus ring

        private static readonly object fontLock = new object();
        private static readonly Dictionary<string, Font> fonts = new Dictionary<string, Font>();
        private static HashSet<string> installed;

        // "Segoe UI Variable Text" else "Segoe UI"; semibold uses the
        // "<family> Semibold" face when installed, else FontStyle.Bold.
        public static Font Ui(float pt, bool semibold)
        {
            string family = Pick("Segoe UI Variable Text", "Segoe UI");
            if (semibold)
            {
                string face = family + " Semibold";
                if (Has(face)) return Get(face, pt, FontStyle.Regular);
                return Get(family, pt, FontStyle.Bold);
            }
            return Get(family, pt, FontStyle.Regular);
        }

        // "Cascadia Mono" else "Consolas".
        public static Font Mono(float pt, bool bold)
        {
            return Get(Pick("Cascadia Mono", "Consolas"), pt, bold ? FontStyle.Bold : FontStyle.Regular);
        }

        // Rounded rectangle; radius is clamped to half the shorter side, and
        // radius <= 0 gives a plain rectangle.
        public static GraphicsPath Round(RectangleF r, float radius)
        {
            GraphicsPath p = new GraphicsPath();
            float rad = Math.Min(radius, Math.Min(r.Width, r.Height) / 2f);
            if (rad <= 0f)
            {
                p.AddRectangle(r);
                return p;
            }
            float d = rad * 2f;
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        // Border width in device pixels: 1 px up to 199 %, then 2 px, which is
        // how a browser draws the HTML dashboard's 1 px CSS borders.
        public static int BorderPx(float scale)
        {
            return Math.Max(1, (int)Math.Floor(scale));
        }

        // t = 0 gives a, t = 1 gives b.
        public static Color Mix(Color a, Color b, float t)
        {
            return t <= 0f ? a : t >= 1f ? b : Blend(b, a, t);
        }

        // `amount` of `c` over `under` (both treated as opaque). Used for the
        // 50 % disabled look, so text can still be drawn with TextRenderer.
        public static Color Blend(Color c, Color under, float amount)
        {
            float a = amount * c.A / 255f;
            return Color.FromArgb(255,
                (int)Math.Round(c.R * a + under.R * (1 - a)),
                (int)Math.Round(c.G * a + under.G * (1 - a)),
                (int)Math.Round(c.B * a + under.B * (1 - a)));
        }

        private static Font Get(string family, float pt, FontStyle style)
        {
            float px = Math.Max(1f, pt * 96f / 72f);
            string key = family + "|" + px.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture) + "|" + (int)style;
            lock (fontLock)
            {
                Font f;
                if (fonts.TryGetValue(key, out f)) return f;
                try
                {
                    f = new Font(family, px, style, GraphicsUnit.Pixel);
                }
                catch (ArgumentException)
                {
                    f = new Font(FontFamily.GenericSansSerif, px, style, GraphicsUnit.Pixel);
                }
                fonts[key] = f;
                return f;
            }
        }

        private static string Pick(string first, string fallback)
        {
            return Has(first) ? first : fallback;
        }

        private static bool Has(string family)
        {
            lock (fontLock)
            {
                if (installed == null)
                {
                    installed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    using (InstalledFontCollection fc = new InstalledFontCollection())
                    {
                        foreach (FontFamily ff in fc.Families) installed.Add(ff.Name);
                    }
                }
                return installed.Contains(family);
            }
        }
    }
}
