using System;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

namespace Roundtable.Desktop
{
    // Roundtable.exe --url http://127.0.0.1:3737/
    // The Toolbox (or the user) starts the Roundtable server; this window shows it.
    public static class Program
    {
        private const string InstanceName = @"Local\ThongKhongToolbox.Roundtable.Desktop";
        private const string ShowEventName = InstanceName + ".Show";
        private static readonly HttpClient client = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        private static Application app = null!;
        private static MainWindow window = null!;
        private static Uri home = null!;
        private static TrayIcon tray = null!;
        private static bool quitting;

        internal static DesktopSettings Settings { get; private set; } = null!;

        [STAThread]
        public static int Main(string[] args)
        {
            var url = ArgValue(args, "--url") ?? "http://127.0.0.1:3737/";
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)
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

            home = uri;
            Settings = DesktopSettings.Load();
            app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            window = new MainWindow(uri, Settings);
            tray = new TrayIcon(() => window.ShowFromTray(), () => _ = QuitAsync());
            window.Closed += (_, _) => app.Shutdown();
            app.SessionEnding += (_, _) =>
            {
                window.AllowClose = true;
                tray.Dispose();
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
            mutex.ReleaseMutex();
            GC.KeepAlive(mutex);
            return exitCode;
        }

        internal static async Task QuitAsync()
        {
            if (quitting) return;
            quitting = true;
            try
            {
                using var response = await client.PostAsync(new Uri(home, "api/shutdown"), null).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // The server may already have stopped.
            }

            await app.Dispatcher.InvokeAsync(() =>
            {
                tray.Dispose();
                window.AllowClose = true;
                window.Close();
                app.Shutdown();
            });
        }

        internal static string? ArgValue(string[] args, string name)
        {
            for (var i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return null;
        }
    }
}
