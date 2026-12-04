using System;
using System.Diagnostics;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Controls;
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
