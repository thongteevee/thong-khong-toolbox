using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Toolbox
{
    internal static class WorkdayEntry
    {
        private static Process helper;

        internal sealed class Login
        {
            public string Ucid { get; set; }
            public string Password { get; set; }
        }

        internal sealed class Day
        {
            public string Date { get; set; }
            public string Hours { get; set; }
            public string Shift { get; set; }
        }

        internal static Day[] Prepare(TimesheetWeek week)
        {
            var approved = week.Rows.Where(row => row.Period.Approved).ToArray();
            // Unread records (week.Unavailable) only warn in the confirmation: a called-out shift can leave one behind.
            if (approved.Any(row => !row.Period.PaidMinutes.HasValue))
                throw new InvalidOperationException("Refresh Sling before adding hours. Some approved time may be missing.");
            return approved.Where(row => row.Period.PaidMinutes.Value > 0).OrderBy(row => row.Period.Start)
                .Select(row => new Day
                {
                    Date = Planner.Local(row.Period.Start).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    Hours = Math.Round(row.Period.PaidMinutes.Value / 60, 2, MidpointRounding.AwayFromZero)
                        .ToString("0.##", CultureInfo.InvariantCulture),
                    Shift = row.Shift.Name
                }).ToArray();
        }

        internal sealed class Result
        {
            internal string Message;
            internal string Screenshot;
        }

        internal static Task<Result> Add(Day[] days, Login login, IProgress<string> progress, CancellationToken token)
        {
            return Task.Run(() => Run(days, login, progress, token), token);
        }

        private static Result Run(Day[] days, Login login, IProgress<string> progress, CancellationToken token)
        {
            var assembly = Assembly.GetExecutingAssembly();
            var folder = Path.Combine(LocalData.ToolboxFolder, "Workday");
            var bundle = Path.Combine(folder, "runtime-" + assembly.GetName().Version);
            var script = Path.Combine(bundle, "workday-entry.cjs");
            if (!File.Exists(script))
            {
                using (var zip = assembly.GetManifestResourceStream("Workday.Playwright.zip"))
                using (var worker = assembly.GetManifestResourceStream("Workday.Entry.cjs"))
                {
                    if (zip == null || worker == null) throw new InvalidOperationException("This build does not include the Workday browser helper.");
                    var staging = Path.Combine(folder, "runtime-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(staging);
                    using (var archive = new ZipArchive(zip, ZipArchiveMode.Read))
                    {
                        foreach (var entry in archive.Entries)
                        {
                            var target = Path.GetFullPath(Path.Combine(staging, entry.FullName));
                            if (!target.StartsWith(staging + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                                throw new InvalidOperationException("Invalid browser helper package.");
                            if (entry.Name.Length == 0) { Directory.CreateDirectory(target); continue; }
                            Directory.CreateDirectory(Path.GetDirectoryName(target));
                            using (var source = entry.Open())
                            using (var file = new FileStream(target, FileMode.CreateNew)) source.CopyTo(file);
                        }
                    }
                    using (var file = new FileStream(Path.Combine(staging, "workday-entry.cjs"), FileMode.CreateNew)) worker.CopyTo(file);
                    try { Directory.Move(staging, bundle); }
                    catch (IOException) { if (!File.Exists(script)) throw; }
                }
            }
            token.ThrowIfCancellationRequested();
            var screenshots = Path.Combine(folder, "Screenshots");
            var screenshot = Path.Combine(screenshots, "Workday-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) +
                "-" + Guid.NewGuid().ToString("N") + ".png");
            // Use Node's full path. A bare "node.exe" is looked up in Toolbox's own folder first, so a
            // node.exe saved next to the portable app (for example in Downloads) would receive the login.
            var node = Roundtable.RoundtableLauncher.FindNode();
            if (node == null) throw new InvalidOperationException("Install Node.js to use Workday in Edge.");
            var info = new ProcessStartInfo(node, "\"" + script + "\"")
            {
                WorkingDirectory = bundle, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8
            };
            if (helper == null || helper.HasExited)
            {
                Stop();
                foreach (var variable in new[] { "DEBUG", "PWDEBUG", "PLAYWRIGHT_DEBUG", "NODE_DEBUG", "NODE_OPTIONS", "NODE_PATH", "NODE_V8_COVERAGE" })
                    info.EnvironmentVariables.Remove(variable);
                try { helper = Process.Start(info); }
                catch (Win32Exception) { throw new InvalidOperationException("Install Node.js to use Workday in Edge."); }
                helper.BeginErrorReadLine();
            }
            var process = helper;
            using (token.Register(() => { try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { } catch (Win32Exception) { } }))
            {
                string output;
                try
                {
                    var request = Encoding.UTF8.GetBytes(LocalData.Json().Serialize(new { days, login, screenshot, profile = Path.Combine(folder, "EdgeProfile") }) + "\n");
                    try
                    {
                        process.StandardInput.BaseStream.Write(request, 0, request.Length);
                        process.StandardInput.BaseStream.Flush();
                    }
                    finally { Array.Clear(request, 0, request.Length); }
                    output = process.StandardOutput.ReadLine();
                    while (output != null && output.StartsWith("{", StringComparison.Ordinal))
                    {
                        token.ThrowIfCancellationRequested();
                        var update = LocalData.Json().Deserialize<Dictionary<string, string>>(output);
                        string message;
                        if (update.TryGetValue("progress", out message)) progress.Report(message);
                        output = process.StandardOutput.ReadLine();
                    }
                }
                catch (IOException) { output = null; }
                token.ThrowIfCancellationRequested();
                if (String.IsNullOrEmpty(output)) throw new InvalidOperationException("The Edge helper stopped. Check Workday before retrying.");
                return new Result { Message = LocalData.Json().Deserialize<string>(output),
                    Screenshot = File.Exists(screenshot) ? screenshot : null };
            }
        }

        internal static void Stop()
        {
            if (helper == null) return;
            try { if (!helper.HasExited) helper.StandardInput.Close(); }
            catch (IOException) { }
            helper.Dispose();
            helper = null;
        }
    }
}
