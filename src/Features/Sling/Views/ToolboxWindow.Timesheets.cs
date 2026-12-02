using System;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;

namespace Toolbox
{
    internal sealed partial class ToolboxWindow
    {
        private DateTime timesheetMonday;
        private TimesheetWeek timesheetWeek;

        private void WireTimesheets()
        {
            Get<Button>("EarlierTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(-7)); };
            Get<Button>("LaterTimesheets").Click += async delegate { await ShowTimesheetWeek(timesheetMonday.AddDays(7)); };
            Get<Button>("CurrentTimesheets").Click += async delegate { await ShowTimesheetWeek(CurrentTimesheetMonday()); };
            Get<Button>("RefreshTimesheetsButton").Click += async delegate
            {
                if (busy) return;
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
            if (busy || monday > CurrentTimesheetMonday() || monday == timesheetMonday) return;
            timesheetMonday = monday;
            ResetTimesheets();
            await RefreshTimesheets();
        }

        private void ResetTimesheets()
        {
            timesheetWeek = null;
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
