using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace Toolbox
{
    internal sealed class TimesheetRow
    {
        internal readonly Slot Shift;
        internal readonly WorkPeriod Period;
        internal readonly DateTimeOffset? OriginalStart;
        internal readonly DateTimeOffset? OriginalEnd;

        internal TimesheetRow(Slot shift, WorkPeriod period, DateTimeOffset? originalStart, DateTimeOffset? originalEnd)
        {
            Shift = shift;
            Period = period;
            OriginalStart = originalStart;
            OriginalEnd = originalEnd;
        }
    }

    internal sealed class TimesheetWeek
    {
        internal List<TimesheetRow> Rows = new List<TimesheetRow>();
        internal int Unavailable;
    }

    internal sealed partial class SlingClient
    {
        internal async Task<TimesheetWeek> ReadTimesheetWeek(DateTime monday, DateTimeOffset now)
        {
            var from = Planner.At(monday, TimeSpan.Zero);
            var until = Planner.At(monday.AddDays(7), TimeSpan.Zero);
            var result = new TimesheetWeek();
            if (from > now) return result;
            await VerifyAccount().ConfigureAwait(false);
            // Include shifts in the adjacent weeks so edits to the paid date can cross a week boundary.
            var schedule = await Schedule(Planner.At(monday.AddDays(-7), TimeSpan.Zero),
                Planner.At(monday.AddDays(14), TimeSpan.Zero)).ConfigureAwait(false);
            var shifts = schedule.Where(shift => shift.Kind == "Booked" && shift.Start <= now && !String.IsNullOrEmpty(shift.Id))
                .GroupBy(shift => shift.Id).Select(group => group.First()).OrderBy(shift => shift.Start < from || shift.Start >= until).ToArray();
            using (var gate = new SemaphoreSlim(3))
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20)))
            {
                var batches = await Task.WhenAll(shifts.Select(async shift =>
                {
                    var acquired = false;
                    try
                    {
                        await gate.WaitAsync(timeout.Token).ConfigureAwait(false);
                        acquired = true;
                        return await ReadTimesheetRows(shift, from, until, timeout.Token).ConfigureAwait(false);
                    }
                    catch (InvalidOperationException) { return null; }
                    catch (HttpRequestException) { return null; }
                    catch (OperationCanceledException) { return null; }
                    finally { if (acquired) gate.Release(); }
                })).ConfigureAwait(false);
                result.Unavailable = batches.Count(batch => batch == null);
                result.Rows.AddRange(batches.Where(batch => batch != null).SelectMany(batch => batch).OrderBy(row => row.Period.Start));
            }
            return result;
        }

        private async Task<List<TimesheetRow>> ReadTimesheetRows(Slot shift, DateTimeOffset from, DateTimeOffset until, CancellationToken token)
        {
            var pair = Uri.EscapeDataString(shift.Id) + "/" + account.User;
            var detail = await Get("timesheets/event/" + pair, "Sling timesheet", token, allowMissingUserEvent: true).ConfigureAwait(false);
            var rows = new List<TimesheetRow>();
            if (detail == null) return rows;
            var periods = ParseWorkPeriods(detail, shift, account.User).Where(period => period.Start >= from && period.Start < until).ToList();
            if (periods.Count == 0) return rows;
            object[] history;
            try
            {
                var data = await Get("timesheets/" + pair + "/history", "Sling punch history", token).ConfigureAwait(false);
                history = Api.List(data, "Sling punch history", "history");
            }
            catch (InvalidOperationException) { history = new object[0]; }
            catch (HttpRequestException) { history = new object[0]; }
            catch (OperationCanceledException) { history = new object[0]; }
            foreach (var period in periods) rows.Add(CompareTimesheet(shift, period, history, account.User));
            return rows;
        }

        internal static TimesheetRow CompareTimesheet(Slot shift, WorkPeriod period, object[] history, string employee)
        {
            var start = OriginalPunch(history, employee, period.Start, "clock_in");
            var end = OriginalPunch(history, employee, period.End, "clock_out", "auto_clock_out");
            if (!start.HasValue || !end.HasValue || end.Value <= start.Value)
                return new TimesheetRow(shift, period, null, null);
            return new TimesheetRow(shift, period, start, end);
        }

        private static DateTimeOffset? OriginalPunch(object[] history, string employee, DateTimeOffset current, params string[] types)
        {
            // Each edit carries its previous entry. Walk backward to the original recorded punch.
            string sequence = null;
            foreach (var revision in history.Reverse())
            {
                if (!types.Contains(Api.Text(revision, "type"))) continue;
                var after = Api.Pick(revision, "toEntry");
                // The revision's outer user is the editor. The entry's user owns the punch.
                if (Api.Text(Api.Pick(after, "user"), "id") != employee) continue;
                var afterSequence = Api.Text(after, "baseSequenceId");
                if (sequence != null && sequence != afterSequence) continue;
                DateTimeOffset timestamp;
                if (!ParsePunch(after, out timestamp) || timestamp != current) continue;
                var action = Api.Text(revision, "action");
                if (action == "add") return current;
                if (action != "edit") continue;
                var before = Api.Pick(revision, "prevEntry");
                if (Api.Text(Api.Pick(before, "user"), "id") != employee || !ParsePunch(before, out current)) return null;
                sequence = Api.Text(before, "baseSequenceId");
            }
            return null;
        }

        private static bool ParsePunch(object entry, out DateTimeOffset timestamp)
        {
            return DateTimeOffset.TryParse(Api.Text(entry, "timestamp"), CultureInfo.InvariantCulture, DateTimeStyles.None, out timestamp);
        }
    }
}
