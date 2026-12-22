// DashShot.cs: screenshot harness for the native dashboard (NativeDash.cs).
// Developer tool, not part of PCRemote.exe; launcher\dashshot.bat builds and
// runs it:
//   DashShot.exe <out-dir> [<samples-dir>] [--tall] [--tab1] [--en]
// For each launcher\dashshot\*.json sample × scale {1.0, 1.5, 2.0} × width
// {1100, 600} it renders NativeDash(scale, null) off screen (a never-shown
// host form) into <sample>-<scale>-<width>.png, plus down.png (Apply(null)
// after full.json). --tall makes each picture as tall as the whole page;
// --tab1 selects "HP sebelumnya" first; --en shows the English texts.
// Then checks that Apply with the same data keeps the scroll position and
// the selected tab ("state kept: ok", else exit code 1).

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

namespace PCRemote
{
    internal static class DashShot
    {
        private static readonly string[] Samples = { "empty", "full", "long", "updated", "failed", "noqr" };
        private static readonly float[] Scales = { 1f, 1.5f, 2f };
        private static readonly int[] Widths = { 1100, 600 };

        [STAThread]
        private static int Main(string[] args)
        {
            Application.SetCompatibleTextRenderingDefault(false);
            DashMotion.Override = DashMotionMode.Off; // pictures show the end state
            DashLang.Use("id"); // not the language saved on this PC
            string outDir = null, dataDir = null;
            bool tall = false, tab1 = false;
            foreach (string a in args)
            {
                if (a == "--tall") tall = true;
                else if (a == "--tab1") tab1 = true;
                else if (a == "--en") DashLang.Use("en");
                else if (outDir == null) outDir = a;
                else if (dataDir == null) dataDir = a;
            }
            if (outDir == null) outDir = Path.Combine(Path.GetTempPath(), "dashshot");
            if (dataDir == null) dataDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "dashshot");
            Directory.CreateDirectory(outDir);

            int saved = 0;
            foreach (string name in Samples)
            {
                DashState s = Load(dataDir, name);
                if (s == null) return 1;
                foreach (float scale in Scales)
                {
                    foreach (int width in Widths)
                    {
                        string file = Path.Combine(outDir, name + "-" + scale.ToString("0.0", CultureInfo.InvariantCulture) + "-" + width + ".png");
                        using (Host h = new Host(scale, width, 1400))
                        {
                            h.Dash.Apply(s);
                            if (tab1) Find<DashTabs>(h.Dash).Selected = 1;
                            h.Save(file, tall);
                        }
                        saved++;
                    }
                }
            }

            DashState full = Load(dataDir, "full");
            using (Host h = new Host(1f, 1100, 1400))
            {
                h.Dash.Apply(full);
                h.Dash.Apply(null);
                h.Save(Path.Combine(outDir, "down.png"), tall);
                saved++;
            }
            Console.WriteLine("saved " + saved + " PNGs to " + outDir);

            return StateKept(full) ? 0 : 1;
        }

        private static DashState Load(string dir, string name)
        {
            string path = Path.Combine(dir, name + ".json");
            DashState s = File.Exists(path) ? DashState.Parse(File.ReadAllText(path, Encoding.UTF8)) : null;
            if (s == null) Console.WriteLine("FAIL: cannot read " + path);
            return s;
        }

        private static bool StateKept(DashState full)
        {
            using (Host h = new Host(1f, 1100, 700))
            {
                h.Dash.Apply(full);
                h.Realize();
                DashTabs tabs = Find<DashTabs>(h.Dash);
                h.Dash.AutoScrollPosition = new Point(0, 300);
                if (tabs != null) tabs.Selected = 1;
                h.Dash.Apply(full);
                h.Dash.Apply(full);
                h.Realize();
                int y = -h.Dash.AutoScrollPosition.Y;
                int v = h.Dash.VerticalScroll.Value;
                int tab = tabs != null ? tabs.Selected : -1;
                if (y == 300 && v == 300 && tab == 1)
                {
                    Console.WriteLine("state kept: ok");
                    return true;
                }
                Console.WriteLine("state kept: FAIL (scroll " + y + "/" + v + ", tab " + tab + ")");
                return false;
            }
        }

        private static T Find<T>(Control root) where T : Control
        {
            foreach (Control c in root.Controls)
            {
                T t = c as T;
                if (t != null) return t;
                t = Find<T>(c);
                if (t != null) return t;
            }
            return null;
        }

        // A never-shown form holding the dashboard, so every window is a
        // child of an invisible top-level window: nothing appears on screen.
        private sealed class Host : IDisposable
        {
            public readonly NativeDash Dash;
            private readonly Form form;

            public Host(float scale, int width, int height)
            {
                form = new Form();
                form.AutoScaleMode = AutoScaleMode.None;
                form.FormBorderStyle = FormBorderStyle.None;
                form.ShowInTaskbar = false;
                form.StartPosition = FormStartPosition.Manual;
                form.Location = new Point(-32000, -32000);
                Size size = new Size((int)Math.Round(width * scale), (int)Math.Round(height * scale));
                form.ClientSize = size;
                Dash = new NativeDash(scale, null);
                Dash.Size = size;
                form.Controls.Add(Dash);
                Realize();
            }

            // Creates every control as Show() would, but without showing the
            // form: Control.CreateControl(fIgnoreVisible: true). WM_PRINT only
            // draws children that have a window, and scrolling needs Created.
            public void Realize()
            {
                Create(form);
            }

            private static readonly MethodInfo CreateIgnoringVisible = typeof(Control).GetMethod("CreateControl",
                BindingFlags.NonPublic | BindingFlags.Instance, null, new Type[] { typeof(bool) }, null);

            private static void Create(Control c)
            {
                if (CreateIgnoringVisible != null) CreateIgnoringVisible.Invoke(c, new object[] { true });
                IntPtr h = c.Handle;
                foreach (Control child in c.Controls) Create(child);
            }

            public void Save(string file, bool tall)
            {
                Realize();
                if (tall)
                {
                    int h = Math.Max(Dash.Height, Dash.DisplayRectangle.Height);
                    form.ClientSize = new Size(Dash.Width, h);
                    Dash.Size = form.ClientSize;
                    Realize();
                }
                using (Bitmap bmp = new Bitmap(Dash.Width, Dash.Height, PixelFormat.Format32bppArgb))
                {
                    Dash.DrawToBitmap(bmp, new Rectangle(0, 0, Dash.Width, Dash.Height));
                    bmp.Save(file, ImageFormat.Png);
                }
            }

            public void Dispose()
            {
                form.Dispose();
            }
        }
    }
}
