using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using Toolbox.Roundtable;

namespace Toolbox.Tests
{
    internal static class LaunchChecks
    {
        private static int Main()
        {
            RoundtableLauncher launcher = null;
            try
            {
                var expectedRoot = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "fixture-user-data", "Roundtable");
                Require(String.Equals(Path.GetFullPath(RoundtableLauncher.Root), Path.GetFullPath(expectedRoot),
                    StringComparison.OrdinalIgnoreCase) && !Directory.Exists(expectedRoot),
                    "Launch checks require a fresh fixture folder beside the test executable.");
                var listener = new TcpListener(IPAddress.Loopback, 0);
                listener.Start();
                var port = ((IPEndPoint)listener.LocalEndpoint).Port;
                listener.Stop();
                launcher = new RoundtableLauncher(Console.WriteLine, port);
                Require(RoundtableLauncher.Url.StartsWith("http://127.0.0.1:"), "Default URL must match the IPv4 server binding.");
                Require(!RoundtableLauncher.IsServerUp(launcher.ServerUrl), "Fixture port already in use.");
                Directory.CreateDirectory(RoundtableLauncher.DataFolder);
                CheckNodeLookup();
                CheckRequirementsAndScripts();
                CheckHostBridgeApi();
                CheckMicrophoneUnblock();
                var marker = Path.Combine(RoundtableLauncher.DataFolder, "preserve-fixture.txt");
                File.WriteAllText(marker, "Created by this test run; preserve across install and launch.");
                var timer = Stopwatch.StartNew();
                launcher.StartAsync("Fixture user", CancellationToken.None).GetAwaiter().GetResult();
                Require(timer.Elapsed < TimeSpan.FromSeconds(10), "Automatic launch took too long.");
                Require(launcher.OwnsServer && RoundtableLauncher.IsServerUp(launcher.ServerUrl), "Launcher did not start a healthy server.");
                var folder = RoundtableLauncher.InstalledFolder();
                Require(folder != null && File.Exists(Path.Combine(folder, "public", "index.html")), "Bundled homepage missing.");
                using (var client = new WebClient { Proxy = null })
                    Require(client.DownloadString(launcher.ServerUrl).Contains("Roundtable"), "Homepage did not load.");
                launcher.StartAsync("Fixture user", CancellationToken.None).GetAwaiter().GetResult();
                Require(folder == RoundtableLauncher.InstalledFolder(), "Second launch reinstalled the running app.");
                launcher.StopAsync().GetAwaiter().GetResult();
                Require(!RoundtableLauncher.IsServerUp(launcher.ServerUrl), "Fixture server did not stop.");
                Require(File.ReadAllText(marker).Contains("preserve across"), "Launch changed fixture data.");
                Console.WriteLine("Passed C# automatic install/start, IPv4 readiness, homepage, repeat launch, stop and data preservation.");
                return 0;
            }
            catch (Exception exception) { Console.Error.WriteLine(exception); return 1; }
            finally
            {
                // Only the server owned by this fixture may be stopped. Preserve every fixture file.
                if (launcher != null && launcher.OwnsServer) launcher.StopAsync().GetAwaiter().GetResult();
            }
        }
        private static void CheckNodeLookup()
        {
            var fixture = Path.Combine(RoundtableLauncher.DataFolder, Guid.NewGuid().ToString("N"));
            var shims = Directory.CreateDirectory(Path.Combine(fixture, "shims")).FullName;
            var runtime = Directory.CreateDirectory(Path.Combine(fixture, "runtime")).FullName;
            var executable = Path.Combine(runtime, "node.exe");
            File.WriteAllText(Path.Combine(shims, "node.cmd"), "");
            File.WriteAllText(executable, "");
            var previousPath = Environment.GetEnvironmentVariable("PATH");
            try
            {
                Environment.SetEnvironmentVariable("PATH", shims + Path.PathSeparator + runtime);
                Require(RoundtableLauncher.FindNode() == executable, "Native launch should use node.exe, including when a shim comes first.");
            }
            finally { Environment.SetEnvironmentVariable("PATH", previousPath); }
        }

        private static void CheckRequirementsAndScripts()
        {
            var requirements = RoundtableLauncher.CheckRequirements();
            Require(requirements.Count == 1 && requirements[0].Command == "node", "Launcher requirements should stay minimal (Node.js only; AI CLIs belong in the webapp).");
            var nodeReq = requirements[0];
            Require(nodeReq.CanAutoInstall, "Node.js requirement must support one-click install if missing.");
            var installScript = RoundtableLauncher.BuildInstallScript(nodeReq);
            Require(installScript.Contains(nodeReq.InstallCommand), "Install script missing command for Node.js.");
            var encoded = RoundtableLauncher.EncodePowerShell(installScript);
            Require(System.Text.Encoding.Unicode.GetString(Convert.FromBase64String(encoded)) == installScript, "Encoded install script must decode cleanly.");
        }

        private static void CheckHostBridgeApi()
        {
            string installedId = null;
            string loggedInId = null;
            using (var bridge = new RoundtableHostBridge(
                Console.WriteLine,
                spec =>
                {
                    installedId = spec.Id;
                    var outcome = new RoundtableHostBridge.HostOutcome { Ok = true, Path = "fixture\\" + spec.Command };
                    outcome.Logs.Add("Installed " + spec.Id);
                    return System.Threading.Tasks.Task.FromResult(outcome);
                },
                spec => { loggedInId = spec.Id; return true; }))
            {
                // Unauthorized call without Bearer token must be rejected.
                try
                {
                    var unauth = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/tools");
                    unauth.Proxy = null;
                    using (unauth.GetResponse()) { throw new Exception("Unauthorized bridge call should fail."); }
                }
                catch (WebException ex)
                {
                    var resp = ex.Response as HttpWebResponse;
                    Require(resp != null && resp.StatusCode == HttpStatusCode.Unauthorized,
                        "Expected HTTP 401 from the local host bridge. Received " +
                        (resp == null ? ex.Status + " (" + ex.GetBaseException().Message + ")" : resp.StatusCode.ToString()));
                }

                // Script installers must fail with 400 unless confirmScript: true is explicitly supplied.
                var unconfirmedBody = System.Text.Encoding.UTF8.GetBytes("{\"id\":\"grok\"}");
                try
                {
                    var unconfirmedReq = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/install");
                    unconfirmedReq.Method = "POST";
                    unconfirmedReq.Proxy = null;
                    unconfirmedReq.ContentType = "application/json";
                    unconfirmedReq.Headers["Authorization"] = "Bearer " + bridge.Token;
                    using (var stream = unconfirmedReq.GetRequestStream()) stream.Write(unconfirmedBody, 0, unconfirmedBody.Length);
                    using (unconfirmedReq.GetResponse()) { throw new Exception("Unconfirmed script installer must return 400."); }
                }
                catch (WebException ex)
                {
                    var resp = ex.Response as HttpWebResponse;
                    Require(resp != null && resp.StatusCode == HttpStatusCode.BadRequest, "Unconfirmed script installer must be rejected with 400.");
                }

                // Authenticated POST /install & POST /login delegate strictly by whitelisted ID.
                var req = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/install");
                req.Method = "POST";
                req.Proxy = null;
                req.ContentType = "application/json";
                req.Headers["Authorization"] = "Bearer " + bridge.Token;
                var body = System.Text.Encoding.UTF8.GetBytes("{\"id\":\"grok\",\"confirmScript\":true}");
                using (var stream = req.GetRequestStream()) stream.Write(body, 0, body.Length);
                using (var res = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(res.GetResponseStream()))
                {
                    var json = reader.ReadToEnd();
                    Require(res.StatusCode == HttpStatusCode.OK && installedId == "grok" && json.Contains("Installed grok"), "Host bridge /install did not delegate cleanly.");
                }

                var loginReq = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/login");
                loginReq.Method = "POST";
                loginReq.Proxy = null;
                loginReq.ContentType = "application/json";
                loginReq.Headers["Authorization"] = "Bearer " + bridge.Token;
                using (var stream = loginReq.GetRequestStream()) stream.Write(body, 0, body.Length);
                using (var res = (HttpWebResponse)loginReq.GetResponse())
                {
                    Require(res.StatusCode == HttpStatusCode.OK && loggedInId == "grok", "Host bridge /login did not delegate cleanly.");
                }

                var toolsReq = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/tools");
                toolsReq.Proxy = null;
                toolsReq.Headers["Authorization"] = "Bearer " + bridge.Token;
                using (var res = (HttpWebResponse)toolsReq.GetResponse())
                using (var reader = new StreamReader(res.GetResponseStream()))
                {
                    var json = reader.ReadToEnd();
                    Require(res.StatusCode == HttpStatusCode.OK && json.Contains("\"grok\"") && json.Contains("\"kilo\""), "Host bridge /tools did not enumerate tools.");
                }

                try
                {
                    var badReq = (HttpWebRequest)WebRequest.Create(bridge.BaseUrl + "/install");
                    badReq.Method = "POST";
                    badReq.Proxy = null;
                    badReq.ContentType = "application/json";
                    badReq.Headers["Authorization"] = "Bearer " + bridge.Token;
                    var badBody = System.Text.Encoding.UTF8.GetBytes("{\"id\":\"not-a-tool\"}");
                    using (var stream = badReq.GetRequestStream()) stream.Write(badBody, 0, badBody.Length);
                    using (badReq.GetResponse()) { throw new Exception("Unknown tool id must fail with 400."); }
                }
                catch (WebException ex)
                {
                    var resp = ex.Response as HttpWebResponse;
                    Require(resp != null && resp.StatusCode == HttpStatusCode.BadRequest, "Host bridge must reject non-whitelisted tool ids with 400.");
                }
            }
        }

        private static void CheckMicrophoneUnblock()
        {
            var profile = Path.Combine(RoundtableLauncher.DataFolder, Guid.NewGuid().ToString("N"));
            var defaultDir = Directory.CreateDirectory(Path.Combine(profile, "Default")).FullName;
            var prefs = Path.Combine(defaultDir, "Preferences");
            var content = "{\"profile\":{\"content_settings\":{\"exceptions\":{\"media_stream_mic\":{"
                + "\"http://127.0.0.1:" + RoundtableLauncher.Port + ",*\":{\"setting\":2},"
                + "\"http://localhost:" + RoundtableLauncher.Port + ",*\":{\"setting\":2},"
                + "\"https://example.com,*\":{\"setting\":2},"
                + "\"http://127.0.0.1:" + RoundtableLauncher.Port + ",bad\":{\"setting\":{\"nested\":true}}"
                + "}}}}}";
            File.WriteAllText(prefs, content);
            var lockPath = Path.Combine(profile, "lockfile");
            using (new FileStream(lockPath, FileMode.Create, FileAccess.ReadWrite, FileShare.None))
            {
                Require(!RoundtableLauncher.ClearMicrophoneBlock(profile), "Must not modify Preferences while Edge lockfile is held.");
            }
            Require(RoundtableLauncher.ClearMicrophoneBlock(profile), "Should clear blocked loopback mic entries when profile is unlocked.");
            var updated = File.ReadAllText(prefs);
            Require(!updated.Contains("\"http://127.0.0.1:" + RoundtableLauncher.Port + ",*\""), "Loopback IPv4 mic block was not removed.");
            Require(!updated.Contains("\"http://localhost:" + RoundtableLauncher.Port + ",*\""), "Localhost mic block was not removed.");
            Require(updated.Contains("\"https://example.com,*\""), "Unrelated origin setting must be preserved.");
            Require(Directory.GetFiles(defaultDir, "Preferences.before-mic-reset-*").Length == 1, "Backup must be created before modifying Preferences.");
        }

        private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
    }
}
