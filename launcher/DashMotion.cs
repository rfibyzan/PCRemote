// DashMotion.cs: the few animations of the native dashboard, with the values
// of transitions.dev (duration, easing, distance) rewritten for WinForms.
//
// A DashTween is one number on its way to a target. It always starts from
// where it is now, so reversing halfway never jumps. DashMotion owns the only
// timer: it runs while something moves and stops when nothing does, so an
// idle dashboard costs no CPU.
//
// Windows "Animation effects" off (Settings > Accessibility > Visual effects)
// = Reduced: nothing travels or scales any more, colours still fade.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace PCRemote
{
    internal static class DashEase
    {
        // cubic-bezier(0.22, 1, 0.36, 1): fast start, soft landing, no bounce.
        public static double Out(double t)
        {
            if (t <= 0) return 0;
            if (t >= 1) return 1;
            double lo = 0, hi = 1, u = t;
            for (int i = 0; i < 30; i++)
            {
                if (Bezier(u, 0.22, 0.36) < t) lo = u;
                else hi = u;
                u = (lo + hi) / 2;
            }
            return Bezier(u, 1, 1);
        }

        private static double Bezier(double u, double a, double b)
        {
            double v = 1 - u;
            return 3 * v * v * u * a + 3 * v * u * u * b + u * u * u;
        }
    }

    internal sealed class DashTween
    {
        private double from, target, value;
        private long start;
        private int ms;

        public DashTween(double v)
        {
            from = target = value = v;
        }

        public float Value
        {
            get { return (float)value; }
        }

        public bool Running { get; private set; }

        public void Jump(double v)
        {
            from = target = value = v;
            Running = false;
        }

        public void To(double v, int durationMs, long now)
        {
            if (Running ? v == target : v == value) return;
            if (durationMs <= 0)
            {
                Jump(v);
                return;
            }
            from = value;
            target = v;
            start = now;
            ms = durationMs;
            Running = true;
        }

        // Advances to `now`; true while there is more to come.
        public bool Step(long now)
        {
            if (!Running) return false;
            double t = Math.Max(0, now - start) / (double)ms;
            if (t >= 1)
            {
                Jump(target);
                return false;
            }
            value = from + (target - from) * DashEase.Out(t);
            return true;
        }
    }

    // Something with tweens. Returns false once it rests.
    internal interface IDashAnimated
    {
        bool StepMotion(long now);
    }

    // Off = every change is instant (the screenshot tool).
    internal enum DashMotionMode { Full, Reduced, Off }

    internal static class DashMotion
    {
        public const int PressMs = 150, HoverMs = 150, MoveMs = 250, SwapMs = 250, OpenMs = 250, CloseMs = 150;
        public const float PressScale = 0.96f, IconFrom = 0.25f, PulseLow = 0.35f;
        public const int SwapPx = 4, RisePx = 8;
        private const int PulseHalfMs = 700;

        // Tests and the screenshot tool set these; null = follow Windows.
        public static DashMotionMode? Override = null;
        public static Func<long> Clock = delegate { return Environment.TickCount & int.MaxValue; };

        private static readonly List<IDashAnimated> live = new List<IDashAnimated>();
        private static Timer timer;

        public static DashMotionMode Mode
        {
            get
            {
                if (Override.HasValue) return Override.Value;
                return SystemInformation.TerminalServerSession || !AnimationsOn() ? DashMotionMode.Reduced : DashMotionMode.Full;
            }
        }

        public static bool Reduced
        {
            get { return Mode != DashMotionMode.Full; }
        }

        // moves = the tween changes place or size, so it jumps when reduced.
        public static void Aim(DashTween t, double v, int ms, bool moves)
        {
            DashMotionMode m = Mode;
            if (m == DashMotionMode.Off || (moves && m == DashMotionMode.Reduced)) t.Jump(v);
            else t.To(v, ms, Clock());
        }

        public static void Run(IDashAnimated a)
        {
            if (Mode == DashMotionMode.Off) return;
            if (!live.Contains(a)) live.Add(a);
            if (timer == null)
            {
                timer = new Timer();
                timer.Interval = 15;
                timer.Tick += delegate { Tick(Clock()); };
            }
            if (!timer.Enabled) timer.Start();
        }

        public static void Tick(long now)
        {
            foreach (IDashAnimated a in live.ToArray())
                if (!a.StepMotion(now)) live.Remove(a);
            if (live.Count == 0 && timer != null) timer.Stop();
        }

        // Opacity of a "still trying" dot at `ms` since it started: 1 down to
        // PulseLow and back.
        public static float Pulse(long ms)
        {
            double wave = (1 + Math.Cos(Math.PI * (ms % (2 * PulseHalfMs)) / PulseHalfMs)) / 2;
            return (float)(PulseLow + (1 - PulseLow) * wave);
        }

        [DllImport("user32.dll")]
        private static extern bool SystemParametersInfo(int action, int param, ref int value, int winIni);

        private const int SPI_GETCLIENTAREAANIMATION = 0x1042;

        private static bool AnimationsOn()
        {
            int on = 1;
            return !SystemParametersInfo(SPI_GETCLIENTAREAANIMATION, 0, ref on, 0) || on != 0;
        }
    }
}
