using System;
using System.Drawing;
using Forms = System.Windows.Forms;

namespace Roundtable.Desktop
{
    internal sealed class TrayIcon : IDisposable
    {
        private readonly Icon icon;
        private readonly Forms.ContextMenuStrip menu;
        private readonly Forms.NotifyIcon notifyIcon;
        private readonly Forms.ToolStripMenuItem updateItem;
        private Action? balloonClick;
        private bool disposed;

        public TrayIcon(Action open, Action quit, Action updates)
        {
            icon = new Icon(typeof(TrayIcon).Assembly.GetManifestResourceStream("Roundtable.ico")!);
            menu = new Forms.ContextMenuStrip();
            menu.Items.Add("Open Roundtable", null, (_, _) => open());
            updateItem = new Forms.ToolStripMenuItem("Check for updates", null, (_, _) => updates());
            menu.Items.Add(updateItem);
            menu.Items.Add(new Forms.ToolStripSeparator());
            menu.Items.Add("Quit Roundtable", null, (_, _) => quit());
            notifyIcon = new Forms.NotifyIcon
            {
                Icon = icon,
                Text = "Roundtable",
                ContextMenuStrip = menu,
                Visible = true
            };
            notifyIcon.MouseClick += OpenOnLeftClick;
            notifyIcon.MouseDoubleClick += OpenOnLeftClick;
            notifyIcon.BalloonTipClicked += (_, _) => balloonClick?.Invoke();
            notifyIcon.BalloonTipClosed += (_, _) => balloonClick = null;

            void OpenOnLeftClick(object? sender, Forms.MouseEventArgs e)
            {
                if (e.Button == Forms.MouseButtons.Left) open();
            }
        }

        // Shows "Update to vX" in the menu once a newer version is known.
        public void ShowUpdateAvailable(Version version)
        {
            if (disposed) return;
            updateItem.Text = "Update to v" + version + "…";
            updateItem.Font = new Font(menu.Font, FontStyle.Bold);
        }

        // Back to plain "Check for updates" (no update, or it was pulled or can no longer be verified).
        public void ClearUpdateAvailable()
        {
            if (disposed) return;
            updateItem.Text = "Check for updates";
            updateItem.Font = menu.Font;
        }

        // A short tray notification; onClick runs when the user clicks it.
        public void Notify(string title, string text, Action? onClick = null)
        {
            if (disposed) return;
            balloonClick = onClick;
            notifyIcon.ShowBalloonTip(5000, title, text, Forms.ToolTipIcon.None);
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            notifyIcon.Visible = false;
            notifyIcon.Dispose();
            menu.Dispose();
            icon.Dispose();
        }
    }
}
