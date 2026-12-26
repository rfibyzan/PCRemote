// ShowRequest.cs: opening PCRemote.exe while the same PC Remote already runs
// shows its dashboard instead of restarting everything. Taskbars and launchers
// that open the program again on a click would otherwise drop the phones.
//
// The running launcher owns a named event. Its name holds the folder and the
// build, so a copy from another folder or another version finds nothing and
// replaces the running one as before.
//
// Kept to C# 5 like the rest. Tested by ShowRequestTest.cs.

using System;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace PCRemote
{
    internal sealed class ShowRequest : IDisposable
    {
        private const int AnyProcess = -1;

        [DllImport("user32.dll")]
        private static extern bool AllowSetForegroundWindow(int processId);

        private readonly object gate = new object();
        private EventWaitHandle asked;
        private RegisteredWaitHandle wait;

        /// From the start on, so a click while PC Remote is still starting is kept.
        public ShowRequest(string name)
        {
            asked = new EventWaitHandle(false, EventResetMode.AutoReset, name);
        }

        public static string NameFor(string folder, Guid build)
        {
            string id = folder.TrimEnd('\\', '/').ToLowerInvariant() + "|" + build.ToString("N");
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(id));
                return "Local\\PCRemote.Show." + BitConverter.ToString(hash, 0, 16).Replace("-", "");
            }
        }

        /// True when the same PC Remote runs and was told to show its dashboard.
        public static bool Ask(string name)
        {
            try
            {
                using (EventWaitHandle running = EventWaitHandle.OpenExisting(name))
                {
                    // Windows lets only the program that was just opened come to the front.
                    AllowSetForegroundWindow(AnyProcess);
                    return running.Set();
                }
            }
            catch { return false; }
        }

        /// show runs on a pool thread, once per request.
        public void Listen(Action show)
        {
            lock (gate)
            {
                if (asked == null || wait != null) return;
                wait = ThreadPool.RegisterWaitForSingleObject(asked, delegate { show(); }, null, Timeout.Infinite, false);
            }
        }

        /// When PC Remote starts to close: the next start must be a real one.
        public void Dispose()
        {
            lock (gate)
            {
                if (wait != null) wait.Unregister(null);
                if (asked != null) asked.Dispose();
                wait = null;
                asked = null;
            }
        }
    }
}
