using System;
using System.ComponentModel;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace Roundtable.Desktop
{
    // Roundtable's own updater: shows the new version and notes, downloads RoundtableSetup.exe, checks it against
    // SHA256SUMS.txt and only then hands it to Program, which runs it after Roundtable has quit.
    // Setup reopens Roundtable when it is done.
    internal sealed class UpdaterWindow : Window
    {
        private static readonly Brush Back = Frozen(Color.FromRgb(0x0d, 0x11, 0x17));
        private static readonly Brush Surface =Frozen(Color.FromRgb(0x16, 0x1b, 0x22));
        private static readonly Brush Line = Frozen(Color.FromRgb(0x30, 0x36, 0x3d));
        private static readonly Brush Ink =Frozen(Color.FromRgb(0xe6, 0xed, 0xf3));
        private static readonly Brush Muted = Frozen(Color.FromRgb(0x8b, 0x94, 0x9e));
        private static readonly Brush Accent = Frozen(Color.FromRgb(0x58, 0xa6, 0xff));
        private static readonly Brush Danger = Frozen(Color.FromRgb(0xff, 0x7b, 0x72));

        private readonly UpdateRelease release;
        private readonly Func<VerifiedSetup, System.Threading.Tasks.Task> install;
        private readonly ProgressBar bar;
        private readonly TextBlock status;
        private readonly Button primary;
        private readonly Button secondary;
        private CancellationTokenSource? cancel;
        private bool busy;
        private bool launched;

        public UpdaterWindow(UpdateRelease release, Func<VerifiedSetup, System.Threading.Tasks.Task> install)
        {
            this.release = release;
            this.install = install;
            Title = "Update Roundtable";
            Width = 480;
            SizeToContent = SizeToContent.Height;
            ResizeMode = ResizeMode.NoResize;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            ShowInTaskbar = true;
            FontFamily = new FontFamily("Segoe UI Variable Text, Segoe UI");
            Foreground = Ink;
            try { Icon = System.Windows.Media.Imaging.BitmapFrame.Create(typeof(UpdaterWindow).Assembly.GetManifestResourceStream("Roundtable.ico")!); }
            catch (Exception error) when (error is NotSupportedException || error is FileFormatException || error is ArgumentNullException) { }

            var stack = new StackPanel { Margin = new Thickness(28, 24, 28, 24) };

            var badge = new Border
            {
                Background = Frozen(Color.FromArgb(0x26, 0x58, 0xa6, 0xff)),
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(10, 3, 10, 3),
                HorizontalAlignment = HorizontalAlignment.Left,
                Child = new TextBlock { Text = "Update ready", Foreground = Accent, FontSize = 12, FontWeight = FontWeights.SemiBold },
            };
            stack.Children.Add(badge);
            stack.Children.Add(new TextBlock
            {
                Text = "Roundtable " + release.Version,
                FontSize = 24,
                FontWeight = FontWeights.SemiBold,
                Margin = new Thickness(0, 12, 0, 2),
            });
            stack.Children.Add(new TextBlock { Text = "You have " + UpdateService.CurrentVersion + ". Your chats stay where they are.", Foreground = Muted, FontSize = 13 });

            var notes = new TextBlock
            {
                Text = release.Notes.Length > 0 ? release.Notes : "No release notes.",
                TextWrapping = TextWrapping.Wrap,
                Foreground = release.Notes.Length > 0 ? Ink : Muted,
                FontSize = 13,
                LineHeight = 20,
            };
            stack.Children.Add(new Border
            {
                Background = Surface,
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Margin = new Thickness(0, 16, 0, 16),
                Padding = new Thickness(14, 10, 14, 10),
                Child = new ScrollViewer { MaxHeight = 220, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Content = notes },
            });

            bar = new ProgressBar
            {
                Height = 6,
                Minimum = 0,
                Maximum = 100,
                Foreground = Accent,
                Background = Line,
                BorderThickness = new Thickness(0),
                Visibility = Visibility.Collapsed,
                Margin = new Thickness(0, 0, 0, 8),
            };
            stack.Children.Add(bar);
            status = new TextBlock { Foreground = Muted, FontSize = 12, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 14), Visibility = Visibility.Collapsed };
            stack.Children.Add(status);

            primary = MakeButton("Update now", true);
            secondary = MakeButton("Later", false);
            primary.Click += (_, _) => StartUpdate();
            secondary.Click += (_, _) =>
            {
                if (busy) cancel?.Cancel();
                else Close();
            };
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
            buttons.Children.Add(secondary);
            secondary.Margin = new Thickness(0, 0, 10, 0);
            buttons.Children.Add(primary);
            stack.Children.Add(buttons);

            var card = new Border
            {
                Background = Back,
                BorderBrush = Line,
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(18),
                Margin = new Thickness(12),
                Child = stack,
                Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 18, ShadowDepth = 0, Opacity = 0.45, Color = Colors.Black },
            };
            card.MouseLeftButtonDown += (_, e) =>
            {
                if (e.ButtonState == MouseButtonState.Pressed) { try { DragMove(); } catch (InvalidOperationException) { } }
            };
            Content = card;

            // No SHA256SUMS.txt in this release: show it, but there is nothing to check setup against, so it never runs.
            if (!release.CanVerify)
            {
                primary.IsEnabled = false;
                primary.Opacity = 0.5;
                ((TextBlock)badge.Child).Text = "Can't verify";
                ((TextBlock)badge.Child).Foreground = Danger;
                badge.Background = Frozen(Color.FromArgb(0x26, 0xff, 0x7b, 0x72));
                SetStatus("This release has no " + UpdateMath.SumsName + ", so Roundtable can't check the download and won't install it. "
                    + "Try again after the release is fixed.", true);
            }

            KeyDown += (_, e) =>
            {
                if (e.Key == Key.Escape && !busy) Close();
            };
            Closing += OnClosing;
        }

        private static Brush Frozen(Color c)
        {
            var b = new SolidColorBrush(c);
            b.Freeze();
            return b;
        }

        // A rounded, flat button: filled accent for the main action, outlined for the other.
        private static Button MakeButton(string text, bool main)
        {
            var template = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(17));
            border.SetValue(Border.PaddingProperty, new Thickness(18, 7, 18, 7));
            border.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            border.SetBinding(Border.BorderBrushProperty, new System.Windows.Data.Binding("BorderBrush") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            border.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            var content = new FrameworkElementFactory(typeof(ContentPresenter));
            content.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            content.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(content);
            template.VisualTree = border;

            var button = new Button
            {
                Content = text,
                Template = template,
                MinWidth = 110,
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Cursor = Cursors.Hand,
                Background = main ? Accent : Brushes.Transparent,
                BorderBrush = main ? Accent : Line,
                Foreground = main ? Back : Ink,
            };
            button.IsEnabledChanged += (_, _) => button.Opacity = button.IsEnabled ? 1 : 0.5;
            return button;
        }

        private async void StartUpdate()
        {
            if (busy || launched || !release.CanVerify) return;
            busy = true;
            cancel = new CancellationTokenSource();
            primary.IsEnabled = false;
            secondary.Content = "Cancel";
            bar.Visibility = Visibility.Visible;
            bar.IsIndeterminate = true;
            SetStatus("Downloading…", false);

            var progress = new Progress<double?>(p =>
            {
                if (p is double value)
                {
                    bar.IsIndeterminate = false;
                    bar.Value = value;
                    SetStatus("Downloading… " + (int)value + "%", false);
                }
                else bar.IsIndeterminate = true;
            });

            try
            {
                var setup = await UpdateService.DownloadVerifiedAsync(release, progress, cancel.Token);
                // Cancel or closing the window during the final check stops here: setup is never handed off.
                cancel.Token.ThrowIfCancellationRequested();
                SetStatus("Checked against " + UpdateMath.SumsName + ". Installing…", false);
                bar.IsIndeterminate = true;
                launched = true;
                busy = false;
                Close();
                // Program quits Roundtable (server stopped, single-instance lock released), checks the hash once
                // more and only then starts setup, which reopens Roundtable when it is done.
                await install(setup);
                return;
            }
            catch (OperationCanceledException)
            {
                SetStatus("Stopped.", false);
            }
            catch (InvalidDataException error)
            {
                SetStatus(error.Message, true);
            }
            catch (TimeoutException error)
            {
                SetStatus(error.Message, true);
            }
            catch (Exception error) when (error is HttpRequestException || error is IOException
                                          || error is UnauthorizedAccessException || error is System.ComponentModel.Win32Exception
                                          || error is InvalidOperationException)
            {
                SetStatus("Couldn't update: " + error.Message, true);
            }
            finally
            {
                cancel?.Dispose();
                cancel = null;
            }

            busy = false;
            bar.Visibility = Visibility.Collapsed;
            primary.Content = "Try again";
            primary.IsEnabled = true;
            secondary.Content = "Later";
        }

        private void SetStatus(string text, bool error)
        {
            status.Text = text;
            status.Foreground = error ? Danger : Muted;
            status.Visibility = Visibility.Visible;
        }

        private void OnClosing(object? sender, CancelEventArgs e)
        {
            if (busy) cancel?.Cancel();
        }
    }
}
