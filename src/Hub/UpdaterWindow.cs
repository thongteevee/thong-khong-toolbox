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

        internal UpdaterWindow(string version)
        {
            Title = "Toolbox Update";
            Width = Math.Min(480, SystemParameters.WorkArea.Width * .94);
            SizeToContent = SizeToContent.Height;
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = Brush("#131D30");
            Foreground = Brush("#F2F6FF");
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
            brand.Children.Add(new TextBlock { Text = "Thong Khong Toolbox", VerticalAlignment = VerticalAlignment.Center, FontWeight = FontWeights.SemiBold });
            body.Children.Add(brand);
            phase = new TextBlock { FontSize = 27, FontWeight = FontWeights.SemiBold, TextWrapping = TextWrapping.Wrap };
            body.Children.Add(phase);
            detail = new TextBlock { Foreground = Brush("#B8C9E1"), Margin = new Thickness(0, 5, 0, 18), TextWrapping = TextWrapping.Wrap };
            AutomationProperties.SetLiveSetting(detail, AutomationLiveSetting.Polite);
            body.Children.Add(detail);
            bar = new ProgressBar { Height = 10, Minimum = 0, Maximum = 100, IsIndeterminate = true,
                Background = Brush("#2A3A53"), Foreground = Brush("#61DDC0"), BorderThickness = new Thickness(0) };
            AutomationProperties.SetName(bar, "Update progress");
            body.Children.Add(bar);
            var footer = new DockPanel { Margin = new Thickness(0, 14, 0, 0) };
            action = new Button { Padding = new Thickness(14, 6, 14, 6), MinHeight = 34,
                Margin = new Thickness(10, 0, 0, 0), HorizontalAlignment = HorizontalAlignment.Right,
                Foreground = Brush("#F2F6FF"), Background = Brush("#263850"), BorderBrush = Brush("#637F9C"),
                Visibility = Visibility.Hidden };
            action.Click += delegate { if (onAction != null) onAction(); };
            DockPanel.SetDock(action, Dock.Right);
            footer.Children.Add(action);
            footer.Children.Add(new TextBlock { Text = version, Foreground = Brush("#B8C9E1"),
                TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center });
            body.Children.Add(footer);
            Content = new Border { BorderBrush = Brush("#61DDC0"), BorderThickness = new Thickness(0, 3, 0, 0), Child = body };
            Report("Preparing update", null);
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
