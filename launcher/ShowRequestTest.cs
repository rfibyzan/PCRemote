// ShowRequestTest.cs: checks ShowRequest between two real processes. Console
// program, run by launcher\build.bat and CI before PCRemote.exe is built:
//   csc /nologo /noconfig /target:exe /r:System.dll /r:System.Core.dll /out:ShowRequestTest.exe ShowRequestTest.cs ShowRequest.cs
// Exit code 0 = all cases pass.

using System;
using System.Diagnostics;
using System.Reflection;
using System.Threading;

namespace PCRemote
{
    internal static class ShowRequestTest
    {
        private static int failures;

        private static void Expect(bool pass, string what)
        {
            if (pass) return;
            failures++;
            Console.WriteLine("FAIL: " + what);
        }

        /// What a second start does, in a process of its own.
        private static bool AskElsewhere(string name)
        {
            ProcessStartInfo psi = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "ask " + name);
            psi.UseShellExecute = false;
            using (Process p = Process.Start(psi))
            {
                p.WaitForExit();
                return p.ExitCode == 0;
            }
        }

        private static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "ask") return ShowRequest.Ask(args[1]) ? 0 : 3;

            Guid build = Guid.NewGuid();
            string name = ShowRequest.NameFor("D:\\App\\PCRemote", build);
            Expect(name == ShowRequest.NameFor("d:\\app\\pcremote\\", build), "same folder, written differently");
            Expect(name != ShowRequest.NameFor("D:\\Other\\PCRemote", build), "another folder has its own name");
            Expect(name != ShowRequest.NameFor("D:\\App\\PCRemote", Guid.NewGuid()), "another build has its own name");

            Expect(!AskElsewhere(name), "nothing runs: the second start must go on");

            int shown = 0;
            ShowRequest running = new ShowRequest(name);
            Expect(AskElsewhere(name), "it runs: the second start is answered");
            running.Listen(delegate { Interlocked.Increment(ref shown); });
            Expect(SpinWait.SpinUntil(delegate { return shown == 1; }, 3000), "asked while starting up: shown once the tray is there");
            Expect(AskElsewhere(name), "asked again");
            Expect(SpinWait.SpinUntil(delegate { return shown == 2; }, 3000), "shown again");
            Expect(!AskElsewhere(ShowRequest.NameFor("D:\\App\\PCRemote", Guid.NewGuid())), "another build is not answered: it replaces");
            Thread.Sleep(150);
            Expect(shown == 2, "shown once per request, got " + shown);

            running.Dispose();
            running.Dispose();
            Expect(!AskElsewhere(name), "closing: the second start must go on");

            Console.WriteLine(failures == 0 ? "ShowRequestTest: ok" : "ShowRequestTest: " + failures + " failed");
            return failures == 0 ? 0 : 1;
        }
    }
}
