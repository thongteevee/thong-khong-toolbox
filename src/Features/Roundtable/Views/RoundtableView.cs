using System;
using System.Diagnostics;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace Toolbox.Roundtable
{
    // Launcher page for AI Roundtable: check requirements, install/update, Launch, Stop. Built in code so it
    // picks up the Toolbox theme (implicit styles + DynamicResource brushes) without another XAML resource.
    internal sealed class RoundtableView : UserControl
    {
        private readonly RoundtableLauncher launcher;
        private readonly RoundtableSettings settings;
        private readonly TextBlock statusTitle = new TextBlock { FontSize = 20, FontWeight = FontWeights.SemiBold };
        private readonly TextBlock statusDetail = new TextBlock { Margin = new Thickness(0, 4, 0, 12) };
        private readonly Button launch = new Button { Content = "▶  Start", MinHeight = 44, MinWidth = 140, Margin = new Thickness(0, 0, 8, 6), FontSize = 15 };
        private readonly Button stop = new Button { Content = "Stop", MinHeight = 44, Margin = new Thickness(0, 0, 8, 6) };
        private readonly Button openData = new Button { Content = "Open chats folder", MinHeight = 44, Margin = new Thickness(0, 0, 8, 6) };
        private readonly Button openBrowser = new Button { Content = "Open in browser", MinHeight = 44, Margin = new Thickness(0, 0, 8, 6) };
        private readonly StackPanel requirements = new StackPanel();
        private readonly TextBlock versionText = new TextBlock();
        private readonly Expander diagnostics = new Expander { Header = "Installation details" };
        private readonly Button showLog = new Button { Content = "Show log" };
        private readonly string bundledVersion = RoundtableLauncher.BundledVersion();
        private readonly TextBox userName = new TextBox { Padding = new Thickness(8, 6, 8, 6), MinWidth = 220 };
        private readonly CheckBox stopOnClose = new CheckBox { Content = "Stop the AI server when I close Toolbox", Margin = new Thickness(0, 10, 0, 0) };
        private readonly TextBox logBox = new TextBox { IsReadOnly = true, FontFamily = new FontFamily("Consolas"), FontSize = 12, Height = 160,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto, TextWrapping = TextWrapping.Wrap, Visibility = Visibility.Collapsed, Margin = new Thickness(0, 8, 0, 0) };
        private readonly StringBuilder logText = new StringBuilder();
        private readonly DispatcherTimer poll = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        private bool busy;
        private int stateRevision;
        private string lastError;
        private bool serverRunning;
        private readonly Func<bool> checkServer;
        private readonly Func<string, Task> startServer;
        private readonly Action openWindow;
        private readonly Func<Task> stopServer;

        internal bool IsWorking { get { return busy; } }
        internal bool StopOnClose { get { return settings.StopOnClose; } }

        internal RoundtableView(Func<bool> checkServer = null, Func<string, Task> startServer = null,
            Action openWindow = null, Func<Task> stopServer = null)
        {
            settings = LocalData.LoadPreferences(LocalData.SettingsPath("roundtable"), new RoundtableSettings(), null, null);
            launcher = new RoundtableLauncher(line => Dispatcher.BeginInvoke(new Action(() => AppendLog(line))));
            this.checkServer = checkServer ?? (() => RoundtableLauncher.IsServerUp());
            this.startServer = startServer ?? (name => launcher.StartAsync(name, CancellationToken.None));
            this.openWindow = openWindow ?? RoundtableLauncher.OpenWindow;
            this.stopServer = stopServer ?? (() => launcher.StopAsync());

            HorizontalContentAlignment = HorizontalAlignment.Stretch;
            VerticalContentAlignment = VerticalAlignment.Stretch;
            var page = new StackPanel { Margin = new Thickness(0, 22, 0, 12) };
            page.Children.Add(new TextBlock { Text = "AI Roundtable", FontSize = 29, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) });
            page.Children.Add(Caption("Desktop launcher for AI Roundtable. Manage AIs, one-click CLI installs, sign-ins, API keys, and CLI/API mode inside the web app after Launch.", 0, 18));

            // Hero card: status + Launch / Stop
            var hero = Card();
            var heroStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            heroStack.Children.Add(statusTitle);
            heroStack.Children.Add(statusDetail);
            var actions = new Grid { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };
            for (var i = 0; i < 3; i++)
            {
                actions.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                actions.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            }
            launch.SetResourceReference(StyleProperty, "PrimaryButton");
            actions.Children.Add(launch); actions.Children.Add(openBrowser); actions.Children.Add(stop); actions.Children.Add(openData);
            Grid.SetColumn(stop, 1);
            Grid.SetColumn(openData, 2);
            var toolbar = new Grid();
            toolbar.ColumnDefinitions.Add(new ColumnDefinition());
            var actionColumn = new ColumnDefinition { Width = GridLength.Auto };
            toolbar.ColumnDefinitions.Add(actionColumn);
            toolbar.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            toolbar.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            toolbar.Children.Add(heroStack);
            toolbar.Children.Add(actions);
            Grid.SetRow(actions, 1);
            hero.Child = toolbar;
            page.Children.Add(hero);

            // Requirements
            var req = Card();
            var reqStack = new StackPanel();
            reqStack.Children.Add(Caption("Only Node.js is required here to start the local web server. AI tools, sign-ins, and API keys live inside AI Roundtable.", 0, 10));
            reqStack.Children.Add(requirements);
            var recheck = new Button { Content = "Check again", HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 10, 0, 0) };
            recheck.Click += delegate { RenderRequirements(); };
            reqStack.Children.Add(recheck);
            var tools = new Expander { Header = "Server runtime", Content = reqStack };
            req.Child = tools;

            // Settings
            var prefs = Card();
            var prefStack = new StackPanel();
            prefStack.Children.Add(Title("Settings"));
            prefStack.Children.Add(new Label { Content = "Your name in chats", Target = userName });
            userName.Text = settings.UserName ?? "";
            userName.HorizontalAlignment = HorizontalAlignment.Left;
            userName.LostFocus += delegate { SaveSettings(); };
            prefStack.Children.Add(userName);
            stopOnClose.IsChecked = settings.StopOnClose;
            stopOnClose.Click += delegate { SaveSettings(); };
            prefStack.Children.Add(stopOnClose);
            prefs.Child = prefStack;
            prefs.VerticalAlignment = VerticalAlignment.Top;

            // Version + log
            var about = Card();
            var aboutStack = new StackPanel();
            aboutStack.Children.Add(versionText);
            var aboutActions = new WrapPanel { Margin = new Thickness(0, 10, 0, 0) };
            var reinstall = new Button { Content = "Repair install", Margin = new Thickness(0, 0, 8, 0) };
            reinstall.Click += async delegate { await Run("Repairing…", () => Task.Run(() => RoundtableLauncher.Install())); };
            showLog.Click += delegate
            {
                var visible = logBox.Visibility == Visibility.Visible;
                logBox.Visibility = visible ? Visibility.Collapsed : Visibility.Visible;
                showLog.Content = visible ? "Show log" : "Hide log";
            };
            aboutActions.Children.Add(reinstall); aboutActions.Children.Add(showLog);
            aboutStack.Children.Add(aboutActions);
            aboutStack.Children.Add(logBox);
            diagnostics.Content = aboutStack;
            about.Child = diagnostics;
            var support = new StackPanel();
            support.Children.Add(req);
            support.Children.Add(about);
            var options = new Grid();
            options.ColumnDefinitions.Add(new ColumnDefinition());
            var supportColumn = new ColumnDefinition { Width = new GridLength(0) };
            options.ColumnDefinitions.Add(supportColumn);
            options.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            options.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            options.Children.Add(prefs);
            options.Children.Add(support);
            Grid.SetRow(support, 1);
            page.Children.Add(options);

            page.SizeChanged += delegate
            {
                var wide = page.ActualWidth >= 760;
                var oneButtonPerRow = page.ActualWidth < 290;
                var wrapFolder = page.ActualWidth < 480;
                Grid.SetColumn(stop, oneButtonPerRow ? 0 : 1);
                Grid.SetRow(stop, oneButtonPerRow ? 1 : 0);
                Grid.SetColumn(openData, wrapFolder ? 0 : 2);
                Grid.SetRow(openData, oneButtonPerRow ? 2 : wrapFolder ? 1 : 0);
                Grid.SetRow(actions, wide ? 0 : 1);
                Grid.SetColumn(actions, wide ? 1 : 0);
                supportColumn.Width = wide ? new GridLength(1, GridUnitType.Star) : new GridLength(0);
                Grid.SetRow(support, wide ? 0 : 1);
                Grid.SetColumn(support, wide ? 1 : 0);
                support.Margin = new Thickness(wide ? 12 : 0, 0, 0, 0);
            };

            Content = new ScrollViewer { Content = page, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };

            launch.Click += async delegate { await Launch(); };
            stop.Click += async delegate { await Run("Stopping…", () => this.stopServer()); };
            openData.Click += delegate { Guard(RoundtableLauncher.OpenDataFolder); };
            openBrowser.Click += delegate { Guard(RoundtableLauncher.OpenInBrowser); };
            poll.Tick += async delegate { if (!busy && IsVisible) await RefreshState(); };
            IsVisibleChanged += async delegate { if (IsVisible) { poll.Start(); await RefreshState(); } else poll.Stop(); };
            tools.IsExpanded = RenderRequirements();
        }

        private async Task Launch()
        {
            if (!serverRunning)
            {
                SaveSettings();
                await Run("Starting AI Roundtable…", () => startServer(settings.UserName));
                return;
            }
            await Run("Opening AI Roundtable…", async () =>
            {
                // A stopped server must return to Start; opening a window never starts it implicitly.
                if (await Task.Run(checkServer)) openWindow();
            });
        }

        private async Task Run(string message, Func<Task> action)
        {
            if (busy) return;
            stateRevision++;
            busy = true;
            lastError = null;
            launch.IsEnabled = stop.IsEnabled = false;
            statusTitle.Text = message;
            statusDetail.Text = "";
            try { await action(); }
            catch (Exception exception)
            {
                var text = exception.GetBaseException().Message;
                lastError = text;
                logBox.Visibility = Visibility.Visible;
                showLog.Content = "Hide log";
                diagnostics.IsExpanded = true;
                AppendLog("Error: " + text);
            }
            finally { busy = false; }
            await RefreshState(); // C# 5: no await inside finally
        }

        private async Task RefreshState()
        {
            if (busy) return;
            var revision = ++stateRevision;
            var up = await Task.Run(checkServer);
            if (busy || revision != stateRevision) return;
            serverRunning = up;
            var installed = RoundtableLauncher.InstalledVersion();
            var bundled = bundledVersion;
            if (up)
            {
                statusTitle.Text = "Ready to launch";
                statusTitle.SetResourceReference(TextBlock.ForegroundProperty, "Accent");
                statusDetail.Text = "The server is running on this PC.";
            }
            else
            {
                statusTitle.Text = bundled == null && installed == null ? "Not included in this build" : "Ready to start";
                statusTitle.SetResourceReference(TextBlock.ForegroundProperty, "Ink");
                statusDetail.Text = bundled == null && installed == null ? "Install a Toolbox release that includes AI Roundtable." : "Start the local server, then choose Launch to open your chats.";
            }
            if (lastError != null) { statusTitle.Text = "Action failed"; statusDetail.Text = lastError; }
            launch.Content = up ? "▶  Launch" : "▶  Start";
            launch.IsEnabled = !busy && (up || bundled != null || installed != null);
            stop.IsEnabled = !busy && up;
            openBrowser.IsEnabled = !busy && up;
            versionText.Text = "Bundled with this Toolbox: " + (bundled ?? "none") + "   ·   Installed: " + (installed ?? "not yet") +
                "\nApp files: " + RoundtableLauncher.Root + "\nChats and memory (kept across updates): " + RoundtableLauncher.DataFolder;
        }

        internal async Task StopIfConfigured()
        {
            if (settings.StopOnClose && await Task.Run(checkServer)) await stopServer();
        }

        private bool RenderRequirements()
        {
            bool missing = false;
            requirements.Children.Clear();
            foreach (var item in RoundtableLauncher.CheckRequirements())
            {
                var current = item;
                var row = new DockPanel { Margin = new Thickness(0, 4, 0, 4) };
                var mark = new TextBlock { Text = current.Ok ? "✓" : "✗", FontSize = 16, FontWeight = FontWeights.Bold, Width = 26, VerticalAlignment = VerticalAlignment.Top };
                mark.SetResourceReference(TextBlock.ForegroundProperty, current.Ok ? "Accent" : "PinkAccent");
                DockPanel.SetDock(mark, Dock.Left);
                row.Children.Add(mark);
                if (!current.Ok)
                {
                    missing = true;
                    var actions = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Top };
                    DockPanel.SetDock(actions, Dock.Right);
                    if (current.CanAutoInstall)
                    {
                        var install = new Button { Content = "Install Node.js", MinHeight = 30, Padding = new Thickness(10, 4, 10, 4), Margin = new Thickness(0, 0, 6, 0) };
                        install.SetResourceReference(StyleProperty, "PrimaryButton");
                        install.Click += async delegate
                        {
                            await Run("Installing " + current.Name + "…", () => launcher.InstallRequirementAsync(current, CancellationToken.None));
                            RenderRequirements();
                        };
                        actions.Children.Add(install);
                    }
                    var get = new Button { Content = current.CanAutoInstall ? "Docs" : "How to install", MinHeight = 30, Padding = new Thickness(10, 4, 10, 4) };
                    var link = current.Link;
                    get.Click += delegate { Guard(() => Process.Start(new ProcessStartInfo(link) { UseShellExecute = true })); };
                    actions.Children.Add(get);
                    row.Children.Add(actions);
                }
                var text = new StackPanel();
                text.Children.Add(new TextBlock { Text = current.Name, FontWeight = FontWeights.SemiBold });
                text.Children.Add(Caption(current.Ok ? current.Path : current.Help, 0, 0));
                row.Children.Add(text);
                requirements.Children.Add(row);
            }
            return missing;
        }

        private void SaveSettings()
        {
            settings.UserName = string.IsNullOrWhiteSpace(userName.Text) ? Environment.UserName : userName.Text.Trim();
            settings.StopOnClose = stopOnClose.IsChecked == true;
            Guard(() => LocalData.Save("roundtable", settings));
        }

        private void AppendLog(string line)
        {
            logText.AppendLine(DateTime.Now.ToString("HH:mm:ss") + "  " + line);
            if (logText.Length > 60000) logText.Remove(0, logText.Length - 50000);
            logBox.Text = logText.ToString();
            logBox.ScrollToEnd();
        }

        private void Guard(Action action)
        {
            try { action(); }
            catch (Exception exception) { AppendLog("Error: " + exception.GetBaseException().Message); }
        }

        private static Border Card()
        {
            var border = new Border { Padding = new Thickness(15), Margin = new Thickness(0, 0, 0, 12) };
            border.SetResourceReference(StyleProperty, "Surface");
            return border;
        }

        private static TextBlock Title(string text)
        {
            var block = new TextBlock { Text = text };
            block.SetResourceReference(StyleProperty, "SectionTitle");
            return block;
        }

        private static TextBlock Caption(string text, double top, double bottom)
        {
            var block = new TextBlock { Text = text, Margin = new Thickness(0, top, 0, bottom) };
            block.SetResourceReference(StyleProperty, "Caption");
            return block;
        }
    }
}
