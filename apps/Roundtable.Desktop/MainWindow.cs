using System;
using System.IO;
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
        private readonly WebView2 web = new WebView2();

        public MainWindow(Uri home)
        {
            this.home = home;
            Title = "Roundtable";
            Width = 1280; Height = 860; MinWidth = 420; MinHeight = 480;
            Background = new SolidColorBrush(Color.FromRgb(0x0d, 0x11, 0x17));
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Content = web;
            Loaded += async (_, _) =>
            {
                // Own profile, separate from Edge and from the old --app window profile.
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Root, "webview-profile"));
                await web.EnsureCoreWebView2Async(env);
                web.CoreWebView2.Navigate(home.ToString());
            };
        }
    }
}
