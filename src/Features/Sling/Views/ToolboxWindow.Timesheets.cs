using System;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace Toolbox
{
    internal sealed partial class ToolboxWindow
    {
        private DateTime timesheetMonday;
        private TimesheetWeek timesheetWeek;
        private CancellationTokenSource workdayCancellation;

        private void WireTimesheets()
        {
            Get<Button>("EarlierTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(-7)); };
            Get<Button>("LaterTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(7)); };
            Get<Button>("CurrentTimesheets").Click += async delegate { await ShowTimesheetWeek(CurrentTimesheetMonday()); };
            Get<Button>("SubmitWorkday").Click += async delegate { await AddWorkdayHours(); };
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
            timesheetWeek = null;
            Get<Button>("SubmitWorkday").IsEnabled = false;
            Get<TextBlock>("WorkdayResult").Visibility = Visibility.Collapsed;
            Get<TextBlock>("TimesheetWeekLabel").Text = WeekLabel(timesheetMonday);
            Get<ItemsControl>("TimesheetRows").ItemsSource = null;
            Get<Button>("LaterTimesheets").IsEnabled = timesheetMonday < CurrentTimesheetMonday();
            Get<Button>("CurrentTimesheets").IsEnabled = timesheetMonday != CurrentTimesheetMonday();
            Get<Button>("RefreshTimesheetsButton").IsEnabled = !settings.Demo && slingConnected;
            Get<TextBlock>("TimesheetSummary").Text = settings.Demo ? "Timesheets require a live Sling connection." :
                slingConnected ? "Ready to load from Sling." : "Connect Sling in Settings to view timesheets.";
        }

        private async Task RefreshTimesheets()
        {
            if (busy || timesheetWeek != null || settings.Demo || !slingConnected) return;
            var summary = Get<TextBlock>("TimesheetSummary");
            await Operation("Loading Sling timesheets…", async delegate
            {
                summary.Text = "Loading…";
                try
                {
                    timesheetWeek = await new SlingClient(accounts.Sling).ReadTimesheetWeek(timesheetMonday, DateTimeOffset.UtcNow);
                    Get<ItemsControl>("TimesheetRows").ItemsSource = timesheetWeek.Rows.Select(row => new TimesheetDisplayRow(row)).ToArray();
                    var approved = timesheetWeek.Rows.Where(row => row.Period.Approved).ToArray();
                    summary.Text = approved.Length == 0 ? "No approved time" :
                        TimesheetDisplayRow.Duration(approved.Sum(row => row.Period.PaidMinutes ?? 0)) + " approved";
                    if (approved.Length > 0 && approved.All(row => !row.Period.PaidMinutes.HasValue))
                        summary.Text = "Approved paid time unavailable";
                    else if (approved.Any(row => !row.Period.PaidMinutes.HasValue))
                        summary.Text += " · some paid minutes unavailable";
                    if (timesheetWeek.Unavailable > 0) summary.Text += " · some records unavailable";
                    UpdateWorkdayButton();
                    SetStatus("Sling timesheets loaded.");
                }
                catch (InvalidOperationException error) { ShowTimesheetError(summary, error); }
                catch (HttpRequestException error) { ShowTimesheetError(summary, error); }
                catch (OperationCanceledException error) { ShowTimesheetError(summary, error); }
            });
        }

        private void ShowTimesheetError(TextBlock summary, Exception error)
        {
            summary.Text = "Couldn’t load Sling timesheets. Try Refresh Sling.";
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
                DateTime.ParseExact(day.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture).ToString("ddd, MMM d") + "  ·  " + day.Hours + " h"));
            if (MessageBox.Show(this, review + Environment.NewLine + Environment.NewLine +
                "Save these hours in Workday for you to review and submit later?", "Add Workday hours",
                MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;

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
                var login = ReadWorkdayLogin();
                SetWorkdayResult(login == null ? "Opening Edge. Complete NJIT sign-in if prompted." :
                    "Opening Edge. Approve Duo Push on your phone when prompted.");
                try { SetWorkdayResult(await WorkdayEntry.Add(days, login, cancel.Token)); }
                catch (OperationCanceledException) { SetWorkdayResult("Stopped. Check Workday for any entries already saved."); }
                catch (Exception error) { SetWorkdayResult(error.Message); }
                finally
                {
                    workdayCancellation = null;
                    Get<FrameworkElement>("Heading").IsEnabled = true;
                    Get<FrameworkElement>("Navigation").IsEnabled = true;
                    Get<Button>("EarlierTimesheets").IsEnabled = true;
                    Get<Button>("LaterTimesheets").IsEnabled = timesheetMonday < CurrentTimesheetMonday();
                    Get<Button>("CurrentTimesheets").IsEnabled = timesheetMonday != CurrentTimesheetMonday();
                    Get<Button>("RefreshTimesheetsButton").IsEnabled = true;
                    Get<Button>("CancelWorkday").Visibility = Visibility.Collapsed;
                    UpdateWorkdayButton();
                }
            }
        }

        private void SetWorkdayResult(string message)
        {
            var result = Get<TextBlock>("WorkdayResult");
            result.Text = message;
            result.Visibility = Visibility.Visible;
        }
    }

    internal sealed class TimesheetDisplayRow
    {
        public string Shift { get; private set; }
        public string Original { get; private set; }
        public string Elapsed { get; private set; }
        public string Approved { get; private set; }
        public string Paid { get; private set; }

        internal TimesheetDisplayRow(TimesheetRow row)
        {
            Shift = row.Shift.Name;
            Original = row.OriginalStart.HasValue ? Range(row.OriginalStart.Value, row.OriginalEnd.Value) : "History unavailable";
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

        internal static string Duration(double minutes)
        {
            var hours = Math.Floor(minutes / 60);
            var remainder = minutes % 60;
            return (hours > 0 ? hours.ToString("0", CultureInfo.CurrentCulture) + "h " : "") +
                remainder.ToString("0.##", CultureInfo.CurrentCulture) + "m";
        }
    }
}
