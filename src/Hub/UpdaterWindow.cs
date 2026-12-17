using System;
using System.ComponentModel;
using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Toolbox
{
    internal sealed class UpdaterWindow : Window
    {
        private readonly TextBlock phase;
        private readonly TextBlock detail;
        private readonly ProgressBar bar;
        private readonly Button action;
        private Action onAction;
        private bool cancelOnClose;
        private bool canClose;

        // miku: the teal and pink theme. art: also show the original Miku illustration (KEI / Crypton Future Media, CC BY-NC 3.0).
        internal UpdaterWindow(string version, bool miku = false, bool art = false)
        {
            // Background, text, muted text, bar track, bar start, bar end, button fill, button line, top line.
            var c = miku
                ? new[] { "#FFF4F9", "#213E43", "#52696F", "#F8D3E5", "#39C5BB", "#E8A2C4", "#BDEBE4", "#74BBB0", "#E8A2C4" }
                : new[] { "#131D30", "#F2F6FF", "#B8C9E1", "#2A3A53", "#61DDC0", "#61DDC0", "#263850", "#637F9C", "#61DDC0" };
            art = miku && art;
            Title = "Toolbox Update";
            Width = Math.Min(art ? 600 : 480, SystemParameters.WorkArea.Width * .94);
            SizeToContent = SizeToContent.Height;
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = Brush(c[0]);
            Foreground = Brush(c[1]);
            FontFamily = new FontFamily("Segoe UI");
            FontSize = 14;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Toolbox.ico"))
                if (stream != null) Icon = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);

            var body = new StackPanel { Margin = new Thickness(30, 24, 30, 24) };
            var brand = new DockPanel { Margin = new Thickness(0, 0, 0, 21), LastChildFill = true };
            if (Icon != null)
            {
                brand.Children.Add(new Image { Source = Icon, Width = 30, Height = 30, Margin = new Thickness(0, 0, 10, 0) });
            }
            brand.Children.Add(new TextBlock { Text = miku ? "Thong Khong Toolbox  \u266A" : "Thong Khong Toolbox", VerticalAlignment = VerticalAlignment.Center, FontWeight = FontWeights.SemiBold });
            body.Children.Add(brand);
            phase = new TextBlock { FontSize = 27, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap };
            body.Children.Add(phase);
            detail = new TextBlock { Foreground = Brush(c[2]), Margin = new Thickness(0, 5, 0, 18), TextWrapping = TextWrapping.Wrap };
            AutomationProperties.SetLiveSetting(detail, AutomationLiveSetting.Polite);
            body.Children.Add(detail);
            bar = new ProgressBar { Height = 10, Minimum = 0, Maximum = 100, IsIndeterminate = true,
                Background = Brush(c[3]), BorderThickness = new Thickness(0),
                Foreground = new LinearGradientBrush((Color)ColorConverter.ConvertFromString(c[4]), (Color)ColorConverter.ConvertFromString(c[5]), 0) };
            AutomationProperties.SetName(bar, "Update progress");
            body.Children.Add(bar);
            var footer = new DockPanel { Margin = new Thickness(0, 14, 0, 0) };
            action = new Button { Padding = new Thickness(14, 6, 14, 6), MinHeight = 34,
                Margin = new Thickness(10, 0, 0, 0), HorizontalAlignment = HorizontalAlignment.Right,
                Foreground = Brush(c[1]), Background = Brush(c[6]), BorderBrush = Brush(c[7]),
                Visibility = Visibility.Hidden };
            action.Click += delegate { if (onAction != null) onAction(); };
            DockPanel.SetDock(action, Dock.Right);
            footer.Children.Add(action);
            footer.Children.Add(new TextBlock { Text = version, Foreground = Brush(c[2]),
                TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center });
            body.Children.Add(footer);
            if (art) body.Children.Add(new TextBlock { Text = "Hatsune Miku \u00A9 Crypton Future Media, Inc. 2007 \u00B7 Art by KEI \u00B7 CC BY-NC 3.0",
                Foreground = Brush(c[2]), FontSize = 11, Margin = new Thickness(0, 14, 0, 0), TextWrapping = TextWrapping.Wrap });
            FrameworkElement content = body;
            var picture = art ? MikuPicture() : null;
            if (picture != null)
            {
                body.Margin = new Thickness(14, 24, 30, 20);
                var row = new DockPanel();
                var card = new Border { Background = Brushes.White, CornerRadius = new CornerRadius(14), Margin = new Thickness(22, 22, 4, 22),
                    Padding = new Thickness(6), BorderBrush = Brush(c[5]), BorderThickness = new Thickness(1.5), VerticalAlignment = VerticalAlignment.Center,
                    Child = new Image { Source = picture, Width = 100, Height = 182, Stretch = Stretch.Uniform } };
                AutomationProperties.SetName(card.Child, "Original Hatsune Miku illustration by KEI");
                DockPanel.SetDock(card, Dock.Left);
                row.Children.Add(card);
                row.Children.Add(body);
                content = row;
            }
            Content = new Border { BorderBrush = Brush(c[8]), BorderThickness = new Thickness(0, 3, 0, 0), Child = content };
            Report("Preparing update", null);
        }

        // Miku's full figure from the 600x600 illustration that Build.ps1 embeds.
        private static ImageSource MikuPicture()
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Miku.original-miku.jpg"))
            {
                if (stream == null) return null;
                var full = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                var figure = new CroppedBitmap(full, new Int32Rect(140, 0, 330, 600));
                figure.Freeze();
                return figure;
            }
        }

        private static Brush Brush(string color)
        {
            return new SolidColorBrush((Color)ColorConverter.ConvertFromString(color));
        }

        internal void Report(string stage, double? percent, string message = null)
        {
            phase.Text = stage;
            detail.Text = message ?? (percent.HasValue ? Math.Floor(percent.Value) + "%" : " ");
            bar.IsIndeterminate = !percent.HasValue;
            bar.Value = percent ?? 0;
        }

        internal void SetAction(string label, Action callback, bool closeCancels = false)
        {
            action.Content = label;
            onAction = callback;
            action.Visibility = callback == null ? Visibility.Hidden : Visibility.Visible;
            cancelOnClose = closeCancels;
        }

        internal void AllowClose() { canClose = true; }

        protected override void OnClosing(CancelEventArgs e)
        {
            if (!canClose)
            {
                e.Cancel = true;
                if (cancelOnClose && onAction != null)
                {
                    cancelOnClose = false;
                    Dispatcher.BeginInvoke(onAction);
                }
            }
            base.OnClosing(e);
        }
    }
}
