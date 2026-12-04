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
                var listener = new TcpListener(IPAddress.Loopback, 0);
                listener.Start();
                var port = ((IPEndPoint)listener.LocalEndpoint).Port;
                listener.Stop();
                launcher = new RoundtableLauncher(Console.WriteLine, port);
                Require(RoundtableLauncher.Url.StartsWith("http://127.0.0.1:"), "Default URL must match the IPv4 server binding.");
                Require(!RoundtableLauncher.IsServerUp(launcher.ServerUrl), "Fixture port already in use.");
                Directory.CreateDirectory(RoundtableLauncher.DataFolder);
                CheckNodeLookup();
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
