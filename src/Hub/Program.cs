using System;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

namespace Toolbox
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            // The manifest declares per-monitor DPI. WPF only rescales on DPI changes when this compatibility switch
            // is off; csc builds carry no target-framework setting, so set it before any WPF window is created.
            AppContext.SetSwitch("Switch.System.Windows.DoNotScaleForDpiChanges", false);
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            if (args.Length > 0 && args[0] == "--finish-update")
            {
                try { RunUpdater(args); }
                catch (Exception exception) { MessageBox.Show(exception.GetBaseException().Message, "Toolbox update", MessageBoxButton.OK, MessageBoxImage.Error); }
                return;
            }
            bool first;
            using (var instance = new Mutex(true, @"Local\ThongKhongToolbox.Sling", out first))
            {
                if (!first)
                {
                    MessageBox.Show("Thong Khong Toolbox is already open.", "Thong Khong Toolbox");
                    return;
                }
                // Do not prune existing files at startup. User data and old downloads are preserved.
                try { new Application().Run(new ToolboxWindow()); }
                catch (Exception exception) { MessageBox.Show(exception.GetBaseException().Message, "Thong Khong Toolbox", MessageBoxButton.OK, MessageBoxImage.Error); }
            }
        }

        private static void RunUpdater(string[] args)
        {
            var window = new UpdaterWindow("v" + ToolboxReleases.CurrentVersion);
            window.Report("Waiting for Toolbox to close", null);
            window.Loaded += async delegate
            {
                try
                {
                    var target = await Task.Run(() => ToolboxUpdater.Finish(args, (stage, percent) =>
                        window.Dispatcher.Invoke(() => window.Report(stage, percent))));
                    window.Report("Update complete", 100, "Reopening Toolbox…");
                    await Task.Delay(450);
                    ToolboxUpdater.Reopen(target);
                    window.AllowClose();
                    window.Close();
                }
                catch (Exception exception)
                {
                    window.Report("Update couldn’t finish", 0, exception.GetBaseException().Message);
                    window.AllowClose();
                    window.SetAction("Close", window.Close);
                }
            };
            new Application().Run(window);
        }
    }
}
