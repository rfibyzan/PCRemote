// DashMotionTest.cs: checks the motion numbers of the native dashboard
// (DashMotion.cs). Console program, run by launcher\build.bat and CI before
// PCRemote.exe is built. Prints "DashMotionTest: ok" and exits 0.

using System;

namespace PCRemote
{
    internal static class DashMotionTest
    {
        private static int failures;

        private static void Check(bool cond, string what)
        {
            if (cond) return;
            failures++;
            Console.WriteLine("FAIL: " + what);
        }

        private static bool Near(double a, double b)
        {
            return Math.Abs(a - b) < 0.005;
        }

        private static int Main()
        {
            Check(DashEase.Out(0) == 0 && DashEase.Out(1) == 1, "ease ends");
            Check(DashEase.Out(-1) == 0 && DashEase.Out(2) == 1, "ease clamps");
            Check(Near(DashEase.Out(0.25), 0.7649), "ease at 25 %: " + DashEase.Out(0.25));
            double prev = 0;
            bool rising = true, inside = true;
            for (int i = 1; i <= 200; i++)
            {
                double v = DashEase.Out(i / 200.0);
                if (v < prev) rising = false;
                if (v > 1) inside = false;
                prev = v;
            }
            Check(rising, "ease only rises");
            Check(inside, "ease never overshoots");

            DashTween t = new DashTween(0);
            Check(!t.Running && t.Value == 0, "tween rests");
            t.To(1, 250, 1000);
            Check(t.Running && t.Value == 0, "tween starts where it was");
            Check(t.Step(1100) && t.Value > 0.5f && t.Value < 1f, "tween moves");
            Check(!t.Step(1250) && t.Value == 1f && !t.Running, "tween lands");
            Check(!t.Step(9999) && t.Value == 1f, "tween stays");

            t.To(0, 250, 2000);
            t.Step(2060);
            float mid = t.Value;
            t.To(1, 250, 2060);
            Check(t.Value == mid, "reversing keeps the current value");
            t.Step(2070);
            Check(t.Value > mid, "reversing moves back at once");
            t.Jump(0);
            Check(!t.Running && t.Value == 0, "jump");

            t.To(0, 250, 3000);
            Check(!t.Running, "no motion to where it already is");
            t.To(1, 0, 3000);
            Check(!t.Running && t.Value == 1f, "zero duration jumps");
            t.To(0, 250, 5000);
            Check(t.Step(4000) && t.Value == 1f, "clock going back is safe");

            DashMotion.Override = DashMotionMode.Reduced;
            DashTween move = new DashTween(0), fade = new DashTween(0);
            DashMotion.Aim(move, 1, 250, true);
            DashMotion.Aim(fade, 1, 250, false);
            Check(move.Value == 1f && !move.Running, "reduced: movement jumps");
            Check(fade.Running, "reduced: colour still fades");
            DashMotion.Override = DashMotionMode.Off;
            fade.Jump(0);
            DashMotion.Aim(fade, 1, 250, false);
            Check(fade.Value == 1f && !fade.Running, "off: everything jumps");

            Check(DashMotion.Pulse(0) == 1f, "pulse starts full");
            Check(Near(DashMotion.Pulse(700), 0.35), "pulse low point");
            Check(Near(DashMotion.Pulse(1400), 1), "pulse returns");

            if (failures > 0) return 1;
            Console.WriteLine("DashMotionTest: ok");
            return 0;
        }
    }
}
