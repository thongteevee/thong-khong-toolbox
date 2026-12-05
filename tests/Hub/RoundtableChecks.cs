using System;
using System.Diagnostics;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Threading;
using Toolbox.Roundtable;

namespace Toolbox.Tests
{
    internal static class RoundtableChecks
    {
        internal static void Run()
        {
            var running = false;
            var starts = 0;
            var opens = 0;
            var stops = 0;
            var view = new RoundtableView(() => running,
                name => { starts++; running = true; return Task.FromResult(0); },
                () => opens++, () => { stops++; running = false; return Task.FromResult(0); });
            Invoke(view, "RefreshState");
            var button = (Button)typeof(RoundtableView).GetField("launch", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(view);
            Require(starts == 0 && opens == 0 && button.Content.ToString().Contains("Start"), "Opening the page started the server.");
            Invoke(view, "Launch");
            Require(starts == 1 && opens == 0 && button.Content.ToString().Contains("Launch"), "Start did not remain separate from Launch.");
            CheckLayout(view, button);
            Invoke(view, "Launch");
            Require(starts == 1 && opens == 1, "Launch restarted the server or failed to open the window.");
            // A server stopped externally after polling must not restart on a stale Launch click.
            running = false;
            Invoke(view, "Launch");
            Require(starts == 1 && opens == 1 && button.Content.ToString().Contains("Start"), "Stale Launch implicitly restarted the server.");
            Invoke(view, "Launch");
            var stop = (Button)typeof(RoundtableView).GetField("stop", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(view);
            stop.RaiseEvent(new System.Windows.RoutedEventArgs(Button.ClickEvent));
            Pump(() => !view.IsWorking && button.Content.ToString().Contains("Start"));
            Require(stops == 1 && starts == 2 && opens == 1, "Stop did not restore Start.");
            var failed = new RoundtableView(() => false, name => { throw new InvalidOperationException("Fixture startup failure"); });
            Invoke(failed, "Launch");
            var details = (TextBlock)typeof(RoundtableView).GetField("statusDetail", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(failed);
            var diagnostics = (Expander)typeof(RoundtableView).GetField("diagnostics", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(failed);
            Require(details.Text.Contains("Fixture startup failure") && diagnostics.IsExpanded, "Startup failure lost its inline reason or diagnostic log.");
            Console.WriteLine("Passed explicit Start, separate Launch, stale-state guard, Stop, and no automatic server startup.");
        }

        private static Border CardOf(FrameworkElement control)
        {
            while (control != null && !(control is Border)) control = control.Parent as FrameworkElement;
            return (Border)control;
        }

        private static void CheckLayout(RoundtableView view, Button launch)
        {
            Grid hub;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Toolbox.xaml"))
                hub = (Grid)XamlReader.Load(stream);
            var host = (ContentControl)hub.FindName("RoundtablePage");
            ((ScrollViewer)hub.FindName("HomePage")).Visibility = Visibility.Collapsed;
            host.Visibility = Visibility.Visible;
            host.Content = view;
            var flags = BindingFlags.NonPublic | BindingFlags.Instance;
            var folder = (Button)typeof(RoundtableView).GetField("openData", flags).GetValue(view);
            var prefs = CardOf((TextBox)typeof(RoundtableView).GetField("userName", flags).GetValue(view));
            var tools = CardOf((StackPanel)typeof(RoundtableView).GetField("requirements", flags).GetValue(view));
            var hero = CardOf(launch);
            var scroll = (ScrollViewer)view.Content;
            foreach (var width in new[] { 1144, 425, 905 })
            {
                hub.Measure(new Size(width, 800));
                hub.Arrange(new Rect(0, 0, width, 800));
                hub.UpdateLayout();
                var shots = Environment.GetEnvironmentVariable("TOOLBOX_LAYOUT_SHOTS"); // optional: save a PNG per width
                if (!string.IsNullOrEmpty(shots))
                {
                    var bitmap = new System.Windows.Media.Imaging.RenderTargetBitmap(width, 800, 96, 96, System.Windows.Media.PixelFormats.Pbgra32);
                    bitmap.Render(hub);
                    var png = new System.Windows.Media.Imaging.PngBitmapEncoder();
                    png.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(bitmap));
                    using (var file = System.IO.File.Create(System.IO.Path.Combine(shots, "roundtable-launcher-" + width + ".png"))) png.Save(file);
                }
                Require(Math.Abs(hero.ActualWidth - scroll.ViewportWidth) <= 1 && hero.ActualWidth > host.ActualWidth - 32,
                    "Launch card did not fill the visible page at width " + width);
                var end = folder.TranslatePoint(new Point(folder.ActualWidth, folder.ActualHeight), hero);
                Require(end.X <= hero.ActualWidth - hero.Padding.Right + 1 && end.Y <= hero.ActualHeight - hero.Padding.Bottom + 1,
                    "Open chats folder overflowed the launch card at width " + width);
                var names = new[] { "launch", "openBrowser", "stop", "openData" };
                var boxes = new Rect[names.Length];
                for (var i = 0; i < names.Length; i++)
                {
                    var b = (Button)typeof(RoundtableView).GetField(names[i], flags).GetValue(view);
                    boxes[i] = new Rect(b.TranslatePoint(new Point(), hero), new Size(b.ActualWidth, b.ActualHeight));
                }
                for (var i = 0; i < boxes.Length; i++)
                    for (var j = i + 1; j < boxes.Length; j++)
                    {
                        var overlap = Rect.Intersect(boxes[i], boxes[j]);
                        Require(overlap.IsEmpty || overlap.Width < 1 || overlap.Height < 1,
                            "Launcher buttons " + names[i] + " and " + names[j] + " overlap at width " + width);
                    }
                var toolsStart = tools.TranslatePoint(new Point(), prefs);
                if (width == 425)
                    Require(toolsStart.Y >= prefs.ActualHeight && folder.TranslatePoint(new Point(), launch).Y >= launch.ActualHeight, "Narrow launcher did not stack its cards and actions.");
                else
                    Require(toolsStart.X >= prefs.ActualWidth && Math.Abs(toolsStart.Y) < 1 && Math.Abs(folder.TranslatePoint(new Point(), launch).Y) < 1, "Wide launcher did not align its cards and actions.");
            }
        }

        private static void Invoke(RoundtableView view, string method)
        {
            var task = (Task)typeof(RoundtableView).GetMethod(method, BindingFlags.NonPublic | BindingFlags.Instance).Invoke(view, null);
            Pump(() => task.IsCompleted);
            task.GetAwaiter().GetResult();
        }
        private static void Pump(Func<bool> ready)
        {
            if (ready()) return;
            var elapsed = Stopwatch.StartNew();
            var frame = new DispatcherFrame();
            var timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(5) };
            timer.Tick += delegate { if (ready() || elapsed.Elapsed > TimeSpan.FromSeconds(5)) frame.Continue = false; };
            timer.Start(); Dispatcher.PushFrame(frame); timer.Stop();
            Require(ready(), "Roundtable UI check timed out.");
        }
        private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
    }
}
