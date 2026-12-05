using System;
using System.Windows;

namespace Roundtable.Desktop
{
    // Roundtable.exe --url http://127.0.0.1:3737/
    // The Toolbox (or the user) starts the Roundtable server; this window shows it.
    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            var url = ArgValue(args, "--url") ?? "http://127.0.0.1:3737/";
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || !uri.IsLoopback)
            {
                MessageBox.Show("Roundtable can only open a server on this PC.", "Roundtable");
                return 2;
            }
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            var window = new MainWindow(uri);
            window.Closed += (_, _) => app.Shutdown();
            window.Show();
            return app.Run();
        }

        internal static string? ArgValue(string[] args, string name)
        {
            for (var i = 0; i < args.Length - 1; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            return null;
        }
    }
}
