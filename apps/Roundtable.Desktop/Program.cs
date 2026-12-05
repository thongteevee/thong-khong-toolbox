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
            tray = new TrayIcon(() => window.ShowFromTray(), () => _ = QuitAsync());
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
            int exitCode = app.Run();
            showSignal.Set();
            listener.Join();
            tray.Dispose();
            StopOwnServer();
            mutex.ReleaseMutex();
            GC.KeepAlive(mutex);
            return exitCode;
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
