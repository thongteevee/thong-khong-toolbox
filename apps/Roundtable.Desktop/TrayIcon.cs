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
        private bool disposed;

        public TrayIcon(Action open, Action quit)
        {
            icon = new Icon(typeof(TrayIcon).Assembly.GetManifestResourceStream("Roundtable.ico")!);
            menu = new Forms.ContextMenuStrip();
            menu.Items.Add("Open Roundtable", null, (_, _) => open());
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

            void OpenOnLeftClick(object? sender, Forms.MouseEventArgs e)
            {
                if (e.Button == Forms.MouseButtons.Left) open();
            }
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
