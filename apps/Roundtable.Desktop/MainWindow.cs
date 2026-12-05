using System;
using System.ComponentModel;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Roundtable.Desktop
{
    // The app window: one WebView2 showing the local Roundtable page.
    public sealed class MainWindow : Window
    {
        internal static readonly string Root = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ThongKhongToolbox", "Roundtable");

        private readonly Uri home;
        private readonly DesktopSettings settings;
        private readonly WebView2 web = new WebView2();
        private WindowState lastState = WindowState.Normal;

        // Set by Program when really quitting or when Windows is ending the session.
        public bool AllowClose { get; set; }

        public MainWindow(Uri home, DesktopSettings settings)
        {
            this.home = home;
            this.settings = settings;
            Title = "Roundtable";
            Width = 1280; Height = 860; MinWidth = 420; MinHeight = 480;
            Background = new SolidColorBrush(Color.FromRgb(0x0d, 0x11, 0x17));
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            ApplySavedBounds();
            Content = web;

            // Maximize after the handle exists so it happens on the saved monitor.
            SourceInitialized += (_, _) =>
            {
                UseDarkTitleBar();
                if (settings.Maximized) WindowState = lastState = WindowState.Maximized;
            };
            // Remember Normal/Maximized so un-minimizing and saving keep it.
            StateChanged += (_, _) =>
            {
                if (WindowState != WindowState.Minimized) lastState = WindowState;
            };
            Closing += OnClosing;

            Loaded += async (_, _) =>
            {
                // Own profile, separate from Edge and from the old --app window profile.
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Root, "webview-profile"));
                await web.EnsureCoreWebView2Async(env);
                web.CoreWebView2.PermissionRequested += OnPermissionRequested;
                web.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                web.CoreWebView2.Navigate(home.ToString());
            };
        }

        [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        // The page is dark, so match it with Windows' dark title bar (Windows 10 20H1 and later; ignored elsewhere).
        private void UseDarkTitleBar()
        {
            var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
            var on = 1;
            DwmSetWindowAttribute(hwnd, 20, ref on, sizeof(int));
        }

        public void ShowFromTray()
        {
            Show();
            if (WindowState == WindowState.Minimized) WindowState = lastState;
            Activate();
            Topmost = true;
            Topmost = false;
            Focus();
        }

        private void ApplySavedBounds()
        {
            if (settings.Left is not double left || settings.Top is not double top
                || settings.Width is not double width || settings.Height is not double height) return;
            if (width < MinWidth || height < MinHeight) return;
            if (!TitleBarReachable(new Rect(left, top, width, height))) return;

            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = left; Top = top; Width = width; Height = height;
        }

        // True when a usable part of the title bar lies inside some monitor's work area.
        // Screen reports pixels; WPF uses DIPs. The app is system-DPI aware, so one scale fits all.
        private static bool TitleBarReachable(Rect window)
        {
            double scale;
            using (var g = System.Drawing.Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96.0;
            if (scale <= 0) scale = 1;

            var titleBar = new Rect(window.Left, window.Top, window.Width, 32);
            foreach (var screen in System.Windows.Forms.Screen.AllScreens)
            {
                var a = screen.WorkingArea;
                var work = new Rect(a.Left / scale, a.Top / scale, a.Width / scale, a.Height / scale);
                var visible = Rect.Intersect(titleBar, work);
                if (!visible.IsEmpty && visible.Width >= 120 && visible.Height >= 16) return true;
            }
            return false;
        }

        private void SaveBounds()
        {
            var bounds = WindowState != WindowState.Normal && !RestoreBounds.IsEmpty
                ? RestoreBounds
                : new Rect(Left, Top, Width, Height);
            settings.Left = bounds.Left;
            settings.Top = bounds.Top;
            settings.Width = bounds.Width;
            settings.Height = bounds.Height;
            var state = WindowState == WindowState.Minimized ? lastState : WindowState;
            settings.Maximized = state == WindowState.Maximized;
            settings.Save();
        }

        private void OnClosing(object? sender, CancelEventArgs e)
        {
            SaveBounds();
            if (AllowClose) return;

            e.Cancel = true;
            if (settings.CloseAction == "quit") _ = Program.QuitAsync();
            else Hide();
        }

        // Only the microphone, and only for the page this app opened.
        private void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
        {
            // Don't remember the decision: a later launch may use a different port.
            e.SavesInProfile = false;
            e.State = e.PermissionKind == CoreWebView2PermissionKind.Microphone && SameOrigin(e.Uri)
                ? CoreWebView2PermissionState.Allow
                : CoreWebView2PermissionState.Deny;
        }

        // Messages from the web Settings page: getCloseAction / setCloseAction.
        private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!SameOrigin(e.Source)) return;

            string? type, value;
            try
            {
                using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return;
                type = root.TryGetProperty("type", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null;
                value = root.TryGetProperty("value", out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            }
            catch (JsonException)
            {
                return;
            }

            if (type == "setCloseAction")
            {
                if (value is not ("tray" or "quit")) return;
                settings.CloseAction = value;
                settings.Save();
            }
            else if (type != "getCloseAction")
            {
                return;
            }

            web.CoreWebView2.PostWebMessageAsJson(
                JsonSerializer.Serialize(new { type = "closeAction", value = settings.CloseAction }));
        }

        // Only HTTP(S) URLs with the launch URL's scheme, host and effective port share its origin.
        private bool SameOrigin(string uri)
        {
            return Uri.TryCreate(uri, UriKind.Absolute, out var u)
                && (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps)
                && string.Equals(u.Scheme, home.Scheme, StringComparison.OrdinalIgnoreCase)
                && string.Equals(u.Host, home.Host, StringComparison.OrdinalIgnoreCase)
                && u.Port == home.Port;
        }
    }
}
