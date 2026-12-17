// DashClient.cs: HTTP client the native dashboard uses to talk to the local
// agent (http://127.0.0.1:<port>). Polls GET /api/dashboard, probes whether
// the running agent is new enough, and sends admin POSTs. Callbacks are
// marshalled onto the UI thread. Public methods never throw (except the
// constructor's argument check).

using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PCRemote
{
    internal enum DashProbe { Native, OldAgent, Down }

    internal sealed class DashClient : IDisposable
    {
        private const int PollMs = 2000;
        private const int PollTimeoutMs = 3000;
        private const int ProbeTimeoutMs = 1500;
        private const int GetTimeoutMs = 5000;
        // POSTs run admin work on the agent (update check up to 8 s, autostart
        // runs schtasks and csc); the agent bounds its own work.
        private const int PostTimeoutMs = 60000;

        private readonly Func<int> port;
        private readonly AutoResetEvent wake = new AutoResetEvent(false);
        private volatile bool disposed;
        private Thread poller;

        public DashClient(Func<int> port)
        {
            if (port == null) throw new ArgumentNullException("port");
            this.port = port;
        }

        // Native iff the body parses as the dashboard JSON with status 200;
        // any other answer means a live but old agent; status 0 = no answer.
        public static DashProbe Classify(int status, string contentType, string body)
        {
            if (status == 0) return DashProbe.Down;
            if (status == 200 && DashState.Parse(body) != null) return DashProbe.Native;
            return DashProbe.OldAgent;
        }

        public DashProbe Probe()
        {
            try
            {
                int status;
                string type, body;
                Request("GET", "/api/dashboard", null, ProbeTimeoutMs, out status, out type, out body);
                return Classify(status, type, body);
            }
            catch
            {
                return DashProbe.Down;
            }
        }

        public void Start(Control ui, Action<DashState> onState)
        {
            if (ui == null || onState == null || disposed) return;
            lock (this)
            {
                if (poller != null) return;
                poller = new Thread(delegate() { PollLoop(ui, onState); });
                poller.IsBackground = true;
                poller.Name = "DashClient poll";
                poller.Start();
            }
        }

        public void RefreshNow()
        {
            try { if (!disposed) wake.Set(); }
            catch { }
        }

        public void Post(Control ui, string path, string jsonBody, Action<IDictionary<string, object>> done)
        {
            Call("POST", ui, path, jsonBody ?? "{}", PostTimeoutMs, done);
        }

        public void Get(Control ui, string path, Action<IDictionary<string, object>> done)
        {
            Call("GET", ui, path, null, GetTimeoutMs, done);
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            try { wake.Set(); }
            catch { }
        }

        private void PollLoop(Control ui, Action<DashState> onState)
        {
            try
            {
                while (!disposed && !SafeDisposed(ui))
                {
                    DashState state = null;
                    try
                    {
                        int status;
                        string type, body;
                        Request("GET", "/api/dashboard", null, PollTimeoutMs, out status, out type, out body);
                        if (status == 200) state = DashState.Parse(body);
                    }
                    catch { state = null; }

                    if (disposed || SafeDisposed(ui)) break;
                    Deliver(ui, delegate { onState(state); });

                    try { wake.WaitOne(PollMs); }
                    catch { break; }
                }
            }
            finally
            {
                // Only this thread waits on it; a late Set() from RefreshNow or
                // Dispose() is swallowed by their try/catch.
                try { wake.Close(); }
                catch { }
            }
        }

        private void Call(string method, Control ui, string path, string body, int timeoutMs, Action<IDictionary<string, object>> done)
        {
            if (done == null) return;
            try
            {
                ThreadPool.QueueUserWorkItem(delegate
                {
                    IDictionary<string, object> result = null;
                    try
                    {
                        int status;
                        string type, text;
                        Request(method, path, body, timeoutMs, out status, out type, out text);
                        result = ParseReply(status, text);
                    }
                    catch { result = null; }
                    Deliver(ui, delegate { done(result); });
                });
            }
            catch
            {
                Deliver(ui, delegate { done(null); });
            }
        }

        // Contract for Post/Get callbacks: null means unreachable (status 0) or
        // the body is not a JSON object; otherwise the caller checks "ok".
        // Error statuses (e.g. 409 {ok:false,error}) still return their body.
        public static IDictionary<string, object> ParseReply(int status, string text)
        {
            if (status == 0 || string.IsNullOrEmpty(text)) return null;
            try
            {
                JavaScriptSerializer ser = new JavaScriptSerializer();
                ser.MaxJsonLength = int.MaxValue;
                return ser.DeserializeObject(text) as IDictionary<string, object>;
            }
            catch
            {
                return null;
            }
        }

        private static bool SafeDisposed(Control ui)
        {
            try { return ui.IsDisposed; }
            catch { return true; }
        }

        private static void Deliver(Control ui, Action action)
        {
            try
            {
                if (ui == null || ui.IsDisposed || !ui.IsHandleCreated) return;
                ui.BeginInvoke(action);
            }
            catch { }
        }

        // status 0 = no connection / timeout / port unknown.
        private void Request(string method, string path, string body, int timeoutMs, out int status, out string contentType, out string text)
        {
            status = 0;
            contentType = "";
            text = "";
            int p;
            try { p = port(); }
            catch { return; }
            if (p <= 0) return;

            HttpWebResponse resp = null;
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + p + path);
                req.Method = method;
                req.Proxy = null;
                req.KeepAlive = false;
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                if (method == "POST")
                {
                    req.Headers["X-PCRemote"] = "1";
                    req.ContentType = "application/json";
                    byte[] data = Encoding.UTF8.GetBytes(body ?? "");
                    req.ContentLength = data.Length;
                    using (Stream rs = req.GetRequestStream()) rs.Write(data, 0, data.Length);
                }
                try
                {
                    resp = (HttpWebResponse)req.GetResponse();
                }
                catch (WebException ex)
                {
                    resp = ex.Response as HttpWebResponse;
                    if (resp == null) return;
                }
                status = (int)resp.StatusCode;
                contentType = resp.ContentType ?? "";
                using (Stream s = resp.GetResponseStream())
                using (StreamReader r = new StreamReader(s, Encoding.UTF8))
                    text = r.ReadToEnd();
            }
            catch
            {
                // Keep whatever status was read; a failure before any response leaves 0.
            }
            finally
            {
                if (resp != null) resp.Close();
            }
        }
    }
}
