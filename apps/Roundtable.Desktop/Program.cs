using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using Toolbox.Roundtable;

namespace Roundtable.Desktop
{
    // Roundtable.exe [--url http://127.0.0.1:3737/] [--server-dir <folder with server.js>]
    // Runs on its own: if no Roundtable server answers, it starts the bundled server.js (hidden), waits until it is
    // healthy and loads it. A server that is already running (the Toolbox's, say) is reused, never started twice.
    // On quit it stops only a server it started itself.
    public static class Program
    {
        private const string InstanceName = @"Local\ThongKhongToolbox.Roundtable.Desktop";
        private const string ShowEventName = InstanceName + ".Show";
        private static Application app = null!;
        private static MainWindow window = null!;
        private static TrayIcon tray = null!;
        private static RoundtableServer server = null!;
        private static int quitting;

        internal static DesktopSettings Settings { get; private set; } = null!;

        [STAThread]
        public static int Main(string[] args)
        {
            var url = ArgValue(args, "--url") ?? "http://127.0.0.1:3737/";
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
                || uri.Scheme != Uri.UriSchemeHttp
                || !uri.IsLoopback)
            {
                MessageBox.Show("Roundtable can only open a server on this PC.", "Roundtable");
                return 2;
            }
            // Open the event before the mutex so a second launch can signal before the listener starts.
            using var showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
            using var mutex = new Mutex(true, InstanceName, out bool created);
            // Started again by setup after an update: the old Roundtable may still be shutting down, so wait for it
            // to let go instead of handing over to an app that is about to exit.
            if (!created && HasFlag(args, "--after-update"))
            {
                try { created = mutex.WaitOne(TimeSpan.FromSeconds(60)); }
                catch (AbandonedMutexException) { created = true; } // the old app ended without releasing: it is ours now
            }
            if (!created)
            {
                showSignal.Set();
                return 0;
            }

            var home = new Uri("http://127.0.0.1:" + uri.Port + "/");
            var data = Path.Combine(MainWindow.Root, "data");
            server = new RoundtableServer(ServerFolder(ArgValue(args, "--server-dir")) ?? "", uri.Port, _ => { });
            server.Environment["DATA_DIR"] = data;
            Directory.CreateDirectory(data);

            Settings = DesktopSettings.Load();
            app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            window = new MainWindow(home, Settings);
            window.Ready = StartServerAsync();
            tray = new TrayIcon(() => window.ShowFromTray(), () => _ = QuitAsync(), () => _ = CheckFromTrayAsync());
            window.Closed += (_, _) => app.Shutdown();
            app.SessionEnding += (_, _) =>
            {
                window.AllowClose = true;
                tray.Dispose();
                StopOwnServer();
            };

            var listener = new Thread(() =>
            {
                while (showSignal.WaitOne() && !app.Dispatcher.HasShutdownStarted)
                    app.Dispatcher.BeginInvoke(new Action(() => window.ShowFromTray()));
            }) { IsBackground = true };
            window.Show();
            listener.Start();
            // Start on the dispatcher so the check's continuations (tray, settings) stay on the UI thread.
            app.Dispatcher.BeginInvoke(new Action(() => _ = StartupUpdateCheckAsync()));
            int exitCode = app.Run();
            showSignal.Set();
            listener.Join();
            tray.Dispose();
            StopOwnServer();
            mutex.ReleaseMutex();
            GC.KeepAlive(mutex);
            // An update chosen in the updater starts only now: the server is stopped and the single-instance lock is
            // free, so the Roundtable that setup reopens runs instead of signalling this exiting one.
            var setup = pendingSetup;
            if (setup != null)
            {
                try { UpdateService.StartVerified(setup); } // checks the hash again before running
                catch (Exception error) when (error is InvalidDataException || error is IOException
                                              || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception)
                {
                    MessageBox.Show("Roundtable couldn't install the update: " + error.Message
                        + "\n\nOpen Roundtable and try again.", "Roundtable", MessageBoxButton.OK, MessageBoxImage.Warning);
                }
            }
            return exitCode;
        }

        private static bool HasFlag(string[] args, string name)
        {
            foreach (var arg in args)
                if (string.Equals(arg, name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        // Starts or reuses the server. A failure is shown with what to do, then the app quits.
        private static async Task StartServerAsync()
        {
            try
            {
                await Task.Run(() => server.EnsureRunningAsync(TimeSpan.FromSeconds(25), CancellationToken.None));
            }
            catch (RoundtableServer.StartException error)
            {
                await app.Dispatcher.InvokeAsync(() => ShowStartError(error.Message, error.Fix));
                throw;
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception)
            {
                await app.Dispatcher.InvokeAsync(() => ShowStartError("Roundtable could not start its server: " + error.Message,
                    "Open Roundtable again. If it keeps failing, reinstall Roundtable."));
                throw;
            }
        }

        private static void ShowStartError(string message, string fix)
        {
            var nodeMissing = message.StartsWith("Node.js was not found", StringComparison.Ordinal);
            var text = message + "\n\nTo fix it: " + fix + (nodeMissing ? "\n\nOpen nodejs.org now?" : "");
            var answer = MessageBox.Show(window, text, "Roundtable can't start", nodeMissing ? MessageBoxButton.YesNo : MessageBoxButton.OK, MessageBoxImage.Warning);
            if (nodeMissing && answer == MessageBoxResult.Yes)
            {
                try { Process.Start(new ProcessStartInfo("https://nodejs.org/") { UseShellExecute = true }); }
                catch (System.ComponentModel.Win32Exception) { }
            }
            _ = QuitAsync();
        }

        // The folder with server.js: --server-dir, else the app folder this exe sits in (<app>\desktop\Roundtable.exe),
        // else the installed version named in current.txt.
        internal static string? ServerFolder(string? explicitFolder)
        {
            if (!string.IsNullOrWhiteSpace(explicitFolder)) return Path.GetFullPath(explicitFolder);
            var parent = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, ".."));
            if (File.Exists(Path.Combine(parent, "server.js"))) return parent;
            try
            {
                var marker = Path.Combine(MainWindow.Root, "current.txt");
                if (!File.Exists(marker)) return null;
                var name = File.ReadAllText(marker).Trim();
                if (!name.StartsWith("app-", StringComparison.Ordinal) || name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return null;
                var folder = Path.Combine(MainWindow.Root, name);
                return File.Exists(Path.Combine(folder, "server.js")) ? folder : null;
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException) { return null; }
        }

        internal static async Task QuitAsync()
        {
            if (Interlocked.Exchange(ref quitting, 1) == 1) return;
            await server.StopAsync().ConfigureAwait(false); // only a server this app started

            await app.Dispatcher.InvokeAsync(() =>
            {
                tray.Dispose();
                window.AllowClose = true;
                window.Close();
                app.Shutdown();
            });
        }

        // Updates. ROUNDTABLE_DESKTOP_NO_UPDATES=1 turns the start-up check off (tests, screenshots).
        private static UpdaterWindow? updater;
        private static UpdateRelease? knownUpdate;
        private static Task<UpdateRelease?>? inFlight; // the one check talking to GitHub right now, if any
        private static VerifiedSetup? pendingSetup;

        // From the updater: remember the verified setup and quit. Main starts it once the lock is released.
        // Does nothing once a quit has begun, so a manual quit never ends with setup starting.
        private static Task InstallAndQuitAsync(VerifiedSetup setup)
        {
            if (Volatile.Read(ref quitting) == 1) return Task.CompletedTask;
            pendingSetup = setup;
            return QuitAsync();
        }

        // Starts a check, or joins the one already running, so there is never a second request at the same time.
        // The attempt is recorded in update-check.json when it starts (never in desktop.json), so a check that
        // fails offline is not retried on every restart: the start-up check runs at most once a day.
        // Runs on the UI thread (started from the dispatcher and the tray), so inFlight needs no lock.
        // The start-up path records its own attempt first (and skips GitHub when it can't); manual tray checks
        // always run and only try to record theirs.
        private static Task<UpdateRelease?> RunCheckAsync(bool stampSaved = false)
        {
            if (inFlight != null) return inFlight;
            if (!stampSaved) UpdateCheckStamp.Save(MainWindow.Root, DateTimeOffset.Now);
            inFlight = CheckOnceAsync();
            return inFlight;
        }

        private static async Task<UpdateRelease?> CheckOnceAsync()
        {
            try
            {
                var release = await UpdateService.FindUpdateAsync(CancellationToken.None);
                // A completed check replaces the cached result (a release fixed or pulled since); a failed one keeps it.
                if (quitting == 0 && !UpdateService.LastCheckFailed)
                {
                    knownUpdate = release;
                    // Only a release that can be verified is advertised as ready to install; otherwise the
                    // tray item goes back to plain "Check for updates" (release pulled or SHA256SUMS.txt removed).
                    if (release != null && release.CanVerify) tray.ShowUpdateAvailable(release.Version);
                    else tray.ClearUpdateAvailable();
                }
                return release;
            }
            finally { inFlight = null; }
        }

        // On start, at most once a day: look for a newer release and mention it in the tray. Quiet when offline.
        private static async Task StartupUpdateCheckAsync()
        {
            if (Environment.GetEnvironmentVariable("ROUNDTABLE_DESKTOP_NO_UPDATES") == "1") return;
            if (!UpdateMath.IsCheckDue(UpdateCheckStamp.Load(MainWindow.Root, DateTimeOffset.Now), DateTimeOffset.Now)) return;
            await Task.Delay(TimeSpan.FromSeconds(10));
            // A tray check may have started during the delay (it records its attempt): never send a second request.
            if (quitting == 1 || inFlight != null || knownUpdate != null) return;
            if (!UpdateMath.IsCheckDue(UpdateCheckStamp.Load(MainWindow.Root, DateTimeOffset.Now), DateTimeOffset.Now)) return;
            // If the attempt can't be recorded, skip the automatic request, or every restart would contact GitHub.
            if (!UpdateCheckStamp.Save(MainWindow.Root, DateTimeOffset.Now)) return;
            var release = await RunCheckAsync(stampSaved: true);
            if (quitting == 1 || release == null || !release.CanVerify || updater != null) return;
            tray.Notify("Roundtable " + release.Version + " is ready", "Click to see what's new.", ShowUpdater);
        }

        // Tray "Check for updates": an open updater is just brought forward. Otherwise it always asks GitHub again
        // (or joins the check already running), so a release fixed since the last check is picked up, then opens
        // the updater when there is one or says so.
        private static async Task CheckFromTrayAsync()
        {
            if (updater != null) { ShowUpdater(); return; }
            var release = await RunCheckAsync();
            if (quitting == 1) return;
            if (release != null && knownUpdate != null)
                ShowUpdater();
            else if (UpdateService.LastCheckFailed)
                tray.Notify("Couldn't check for updates", "Check your connection and try again.");
            else
                tray.Notify("Roundtable is up to date", "You have " + UpdateService.CurrentVersion + ".");
        }

        private static void ShowUpdater()
        {
            if (quitting == 1) return;
            if (updater != null)
            {
                updater.Activate();
                return;
            }
            if (knownUpdate == null) return;
            updater = new UpdaterWindow(knownUpdate, InstallAndQuitAsync);
            updater.Closed += (_, _) => updater = null;
            updater.Show();
            updater.Activate();
        }

        private static void StopOwnServer()
        {
            if (server.Owned) Task.Run(() => server.StopAsync()).Wait(TimeSpan.FromSeconds(10));
        }

        internal static string? ArgValue(string[] args, string name)
        {
            for (var i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return null;
        }
    }
}
