using System;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using Forms = System.Windows.Forms;

namespace Toolbox
{
    internal sealed partial class ToolboxWindow
    {
        private DateTime timesheetMonday;
        private TimesheetWeek timesheetWeek;
        private bool timesheetHistoryLoaded;
        private CancellationTokenSource timesheetHistoryCancellation;
        private CancellationTokenSource workdayCancellation;
        private Forms.NotifyIcon workdayNotification;
        private string notificationScreenshot;

        private void WireTimesheets()
        {
            Get<Button>("EarlierTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(-7)); };
            Get<Button>("LaterTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(7)); };
            Get<Button>("CurrentTimesheets").Click += async delegate { await ShowTimesheetWeek(CurrentTimesheetMonday()); };
            Get<Button>("SubmitWorkday").Click += async delegate { await AddWorkdayHours(); };
            Get<CheckBox>("ShowOriginalPunches").Checked += async delegate { await LoadOriginalPunches(); };
            Get<Button>("OpenWorkdayScreenshot").Click += delegate { OpenWorkdayScreenshot(Get<Button>("OpenWorkdayScreenshot").Tag as string); };
            Closed += delegate { if (workdayNotification != null) workdayNotification.Dispose(); };
            Get<Button>("CopyTimesheet").Click += delegate
            {
                if (timesheetWeek == null) return;
                Guard(delegate
                {
                    Clipboard.SetText(TimesheetDisplayRow.WeekSummary(WeekLabel(timesheetMonday),
                        Get<TextBlock>("TimesheetSummary").Text, timesheetWeek));
                    SetStatus("Week summary copied.");
                });
            };
            Get<Button>("CancelWorkday").Click += delegate { if (workdayCancellation != null) workdayCancellation.Cancel(); };
            Get<Button>("RefreshTimesheetsButton").Click += async delegate
            {
                if (busy || workdayCancellation != null) return;
                ResetTimesheets();
                await RefreshTimesheets();
            };
        }

        private static DateTime CurrentTimesheetMonday()
        {
            return Planner.Monday(Planner.Local(DateTimeOffset.UtcNow).Date);
        }

        private async Task ShowTimesheetWeek(DateTime monday)
        {
            if (busy || workdayCancellation != null || monday > CurrentTimesheetMonday() || monday == timesheetMonday) return;
            timesheetMonday = monday;
            ResetTimesheets();
            await RefreshTimesheets();
        }

        private void ResetTimesheets()
        {
            if (timesheetHistoryCancellation != null)
            {
                timesheetHistoryCancellation.Cancel();
                timesheetHistoryCancellation = null;
            }
            timesheetWeek = null;
            timesheetHistoryLoaded = false;
            Get<CheckBox>("ShowOriginalPunches").IsChecked = false;
            Get<Button>("CopyTimesheet").IsEnabled = false;
            Get<Button>("SubmitWorkday").IsEnabled = false;
            Get<Border>("WorkdayResultPanel").Visibility = Visibility.Collapsed;
            Get<TextBlock>("TimesheetWeekLabel").Text = WeekLabel(timesheetMonday);
            Get<ItemsControl>("TimesheetRows").ItemsSource = null;
            Get<CheckBox>("ShowOriginalPunches").Visibility = Visibility.Collapsed;
            Get<Button>("LaterTimesheets").IsEnabled = timesheetMonday < CurrentTimesheetMonday();
            Get<Button>("CurrentTimesheets").IsEnabled = timesheetMonday != CurrentTimesheetMonday();
            Get<Button>("RefreshTimesheetsButton").IsEnabled = !settings.Demo && slingConnected;
            Get<TextBlock>("TimesheetSummary").Text = settings.Demo ? "Available in live mode." :
                slingConnected ? "Refresh to load." : "Connect Sling in Settings.";
        }

        private async Task RefreshTimesheets()
        {
            if (busy || timesheetWeek != null || settings.Demo || !slingConnected) return;
            var summary = Get<TextBlock>("TimesheetSummary");
            var client = new SlingClient(accounts.Sling);

            await Operation("Loading Sling timesheets…", async delegate
            {
                summary.Text = "Loading…";
                try
                {
                    var loaded = await client.ReadTimesheetWeek(timesheetMonday, DateTimeOffset.UtcNow);
                    timesheetWeek = loaded;
                    Get<ItemsControl>("TimesheetRows").ItemsSource = loaded.Rows.Select(row => new TimesheetDisplayRow(row, historyLoading: true)).ToArray();
                    var approved = timesheetWeek.Rows.Where(row => row.Period.Approved).ToArray();
                    summary.Text = approved.Length == 0 ? "No approved time" :
                        TimesheetDisplayRow.Duration(approved.Sum(row => row.Period.PaidMinutes ?? 0)) + " approved";
                    if (approved.Length > 0 && approved.All(row => !row.Period.PaidMinutes.HasValue))
                        summary.Text = "Approved paid time unavailable";
                    else if (approved.Any(row => !row.Period.PaidMinutes.HasValue))
                        summary.Text += " · some paid minutes unavailable";
                    if (timesheetWeek.Unavailable > 0) summary.Text += " · some records unavailable";
                    Get<Button>("CopyTimesheet").IsEnabled = true;
                    Get<CheckBox>("ShowOriginalPunches").Visibility = loaded.Rows.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
                    UpdateWorkdayButton();
                    SetStatus("Ready.");
                }
                catch (SlingClient.RateLimited error)
                {
                    summary.Text = error.Message;
                    SetStatus("");
                }
                catch (InvalidOperationException error) { ShowTimesheetError(summary, error); }
                catch (HttpRequestException error) { ShowTimesheetError(summary, error); }
                catch (OperationCanceledException error) { ShowTimesheetError(summary, error); }
            });
        }

        private async Task LoadOriginalPunches()
        {
            var loaded = timesheetWeek;
            if (loaded == null || loaded.Rows.Count == 0 || timesheetHistoryLoaded || timesheetHistoryCancellation != null) return;
            var client = new SlingClient(accounts.Sling);
            Get<ItemsControl>("TimesheetRows").ItemsSource = loaded.Rows.Select(row => new TimesheetDisplayRow(row, historyLoading: true)).ToArray();
            using (var history = new CancellationTokenSource())
            {
                timesheetHistoryCancellation = history;
                try
                {
                    var enriched = await client.ReadTimesheetHistory(loaded, history.Token);
                    if (loaded != timesheetWeek || history.IsCancellationRequested) return;
                    timesheetWeek = enriched;
                    Get<ItemsControl>("TimesheetRows").ItemsSource = enriched.Rows.Select(row => new TimesheetDisplayRow(row)).ToArray();
                    timesheetHistoryLoaded = true;
                }
                catch (SlingClient.RateLimited error)
                {
                    if (loaded == timesheetWeek && !history.IsCancellationRequested)
                    {
                        Get<CheckBox>("ShowOriginalPunches").IsChecked = false;
                        SetStatus(error.Message);
                    }
                }
                catch (OperationCanceledException) { }
                finally { if (timesheetHistoryCancellation == history) timesheetHistoryCancellation = null; }
            }
        }

        private void ShowTimesheetError(TextBlock summary, Exception error)
        {
            summary.Text = "Couldn’t load timesheets.";
            SetStatus(error.Message);
        }

        private void UpdateWorkdayButton()
        {
            Get<Button>("SubmitWorkday").IsEnabled = timesheetWeek != null && timesheetWeek.Rows.Any(row => row.Period.Approved)
                && workdayCancellation == null;
        }

        private async Task AddWorkdayHours()
        {
            if (busy || timesheetWeek == null || workdayCancellation != null) return;
            WorkdayEntry.Day[] days;
            try { days = WorkdayEntry.Prepare(timesheetWeek); }
            catch (InvalidOperationException error) { SetWorkdayResult(error.Message); return; }
            if (days.Length == 0) { SetWorkdayResult("No approved hours to add."); return; }
            var review = String.Join(Environment.NewLine, days.Select(day =>
                DateTime.ParseExact(day.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture).ToString("ddd, MMM d") + "  ·  " + day.Shift + "  ·  " + day.Hours + " h"));
            var missing = timesheetWeek.Unavailable;
            var warning = missing == 0 ? "" : (missing == 1 ? "1 Sling shift record" : missing + " Sling shift records") +
                " couldn’t be read, so any approved time on it is not included." + Environment.NewLine + Environment.NewLine;
            if (MessageBox.Show(this, warning + review + Environment.NewLine + Environment.NewLine +
                "Save as a draft in Workday?", "Add Workday hours",
                MessageBoxButton.YesNo, missing == 0 ? MessageBoxImage.Question : MessageBoxImage.Warning, MessageBoxResult.No) != MessageBoxResult.Yes) return;

            using (var cancel = new CancellationTokenSource())
            {
                workdayCancellation = cancel;
                UpdateWorkdayButton();
                Get<FrameworkElement>("Heading").IsEnabled = false;
                Get<FrameworkElement>("Navigation").IsEnabled = false;
                Get<Button>("EarlierTimesheets").IsEnabled = false;
                Get<Button>("LaterTimesheets").IsEnabled = false;
                Get<Button>("CurrentTimesheets").IsEnabled = false;
                Get<Button>("RefreshTimesheetsButton").IsEnabled = false;
                Get<Button>("CancelWorkday").Visibility = Visibility.Visible;
                Get<Button>("OpenWorkdayScreenshot").Visibility = Visibility.Collapsed;
                Get<Button>("OpenWorkdayScreenshot").Tag = null;
                var login = ReadWorkdayLogin();
                SetWorkdayResult("Opening Edge…");
                var finished = false;
                var progress = new Progress<string>(message =>
                {
                    if (!finished && !cancel.IsCancellationRequested) SetWorkdayResult(message);
                });
                try
                {
                    var result = await WorkdayEntry.Add(days, login, progress, cancel.Token);
                    SetWorkdayResult(result.Message);
                    var screenshotButton = Get<Button>("OpenWorkdayScreenshot");
                    screenshotButton.Tag = result.Screenshot;
                    screenshotButton.Visibility = result.Screenshot == null ? Visibility.Collapsed : Visibility.Visible;
                    NotifyWorkdayFinished(result.Screenshot);
                }
                catch (OperationCanceledException) { SetWorkdayResult("Stopped. Check Workday for any entries already saved."); }
                catch (Exception error) { SetWorkdayResult(error.Message); }
                finally
                {
                    finished = true;
                    workdayCancellation = null;
                    Get<FrameworkElement>("Heading").IsEnabled = true;
                    Get<FrameworkElement>("Navigation").IsEnabled = true;
                    Get<Button>("EarlierTimesheets").IsEnabled = true;
                    Get<Button>("LaterTimesheets").IsEnabled = timesheetMonday < CurrentTimesheetMonday();
                    Get<Button>("CurrentTimesheets").IsEnabled = timesheetMonday != CurrentTimesheetMonday();
                    Get<Button>("RefreshTimesheetsButton").IsEnabled = !settings.Demo && slingConnected;
                    Get<Button>("CancelWorkday").Visibility = Visibility.Collapsed;
                    UpdateWorkdayButton();
                }
            }
        }

        private void SetWorkdayResult(string message)
        {
            Get<TextBlock>("WorkdayResult").Text = message;
            Get<Border>("WorkdayResultPanel").Visibility = Visibility.Visible;
        }

        private void NotifyWorkdayFinished(string screenshot)
        {
            notificationScreenshot = screenshot;
            if (workdayNotification == null)
            {
                workdayNotification = new Forms.NotifyIcon
                {
                    Icon = System.Drawing.SystemIcons.Information, Text = "Thong Khong Toolbox", Visible = true
                };
                workdayNotification.BalloonTipClicked += delegate
                {
                    var path = notificationScreenshot;
                    Dispatcher.BeginInvoke(new Action(() =>
                    {
                        if (path != null) OpenWorkdayScreenshot(path);
                        else { if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal; Activate(); }
                    }));
                };
            }
            workdayNotification.ShowBalloonTip(6000, "Workday run finished",
                screenshot == null ? "Check Toolbox for the result." : "Click to open the calendar screenshot.", Forms.ToolTipIcon.Info);
        }

        private void OpenWorkdayScreenshot(string path)
        {
            if (path == null) return;
            Guard(delegate
            {
                using (Process.Start(new ProcessStartInfo(path) { UseShellExecute = true })) {}
            });
        }
    }

    internal sealed class TimesheetDisplayRow
    {
        public string Shift { get; private set; }
        public string Original { get; private set; }
        public string Elapsed { get; private set; }
        public string Approved { get; private set; }
        public string Paid { get; private set; }

        internal TimesheetDisplayRow(TimesheetRow row, bool historyLoading = false)
        {
            Shift = row.Shift.Name;
            Original = row.OriginalStart.HasValue ? Range(row.OriginalStart.Value, row.OriginalEnd.Value) :
                historyLoading ? "Loading…" : "History unavailable";
            Elapsed = row.OriginalStart.HasValue ? Duration((row.OriginalEnd.Value - row.OriginalStart.Value).TotalMinutes) + " elapsed" : null;
            Approved = row.Period.Approved ? Range(row.Period.Start, row.Period.End) : "Pending approval";
            Paid = !row.Period.Approved ? null : row.Period.PaidMinutes.HasValue ?
                Duration(row.Period.PaidMinutes.Value) + " paid" : "Paid minutes unavailable";
        }

        private static string Range(DateTimeOffset start, DateTimeOffset end)
        {
            var localStart = Planner.Local(start);
            var localEnd = Planner.Local(end);
            return localStart.ToString("ddd, MMM d · h:mm tt", CultureInfo.CurrentCulture) + " – " +
                localEnd.ToString(localStart.Date == localEnd.Date ? "h:mm tt" : "ddd, MMM d · h:mm tt", CultureInfo.CurrentCulture);
        }

        internal static string WeekSummary(string week, string summary, TimesheetWeek timesheet)
        {
            var lines = new System.Collections.Generic.List<string> { week, summary };
            foreach (var entry in timesheet.Rows.OrderBy(row => row.Period.Start))
            {
                var row = new TimesheetDisplayRow(entry);
                var detail = entry.Period.Approved ? row.Approved + " · " + row.Paid :
                    Range(entry.Period.Start, entry.Period.End) + " · " + row.Approved;
                lines.Add(row.Shift + " · " + detail);
            }
            return String.Join(Environment.NewLine, lines);
        }

        internal static string Duration(double minutes)
        {
            var hours = Math.Floor(minutes / 60);
            var remainder = minutes % 60;
            return (hours > 0 ? hours.ToString("0", CultureInfo.CurrentCulture) + "h " : "") +
                remainder.ToString("0.##", CultureInfo.CurrentCulture) + "m";
        }
    }
}
