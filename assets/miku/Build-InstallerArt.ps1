# Makes the Toolbox installer art from the original Miku illustration (KEI / Crypton Future Media, CC BY-NC 3.0).
# Writes the side-panel and corner images the Inno Setup wizard needs at each display scale. Never overwrites a file.
[CmdletBinding()]
param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'installer-art'))

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;

public static class MikuInstallerArt
{
    static readonly Color Teal = ColorTranslator.FromHtml("#BDEBE4");
    static readonly Color Pink = ColorTranslator.FromHtml("#F8D3E5");
    static readonly Color Accent = ColorTranslator.FromHtml("#007F83");
    static readonly Color PinkAccent = ColorTranslator.FromHtml("#B62F74");

    // The illustration sits on white: clear the white that touches the edges, and soften the outline.
    public static Bitmap CutOut(string path)
    {
        using (var source = new Bitmap(path))
        {
            var image = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(image)) g.DrawImage(source, 0, 0, source.Width, source.Height);
            int w = image.Width, h = image.Height;
            var data = image.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            var px = new int[w * h];
            System.Runtime.InteropServices.Marshal.Copy(data.Scan0, px, 0, px.Length);
            Func<int, int> light = i => Math.Min((px[i] >> 16) & 255, Math.Min((px[i] >> 8) & 255, px[i] & 255));
            var clear = new bool[w * h];
            var queue = new Queue<int>();
            for (int x = 0; x < w; x++) { queue.Enqueue(x); queue.Enqueue((h - 1) * w + x); }
            for (int y = 0; y < h; y++) { queue.Enqueue(y * w); queue.Enqueue(y * w + w - 1); }
            while (queue.Count > 0)
            {
                int i = queue.Dequeue();
                if (clear[i] || light(i) < 232) continue;
                clear[i] = true;
                int x = i % w, y = i / w;
                if (x > 0) queue.Enqueue(i - 1);
                if (x < w - 1) queue.Enqueue(i + 1);
                if (y > 0) queue.Enqueue(i - w);
                if (y < h - 1) queue.Enqueue(i + w);
            }
            for (int i = 0; i < px.Length; i++)
            {
                if (clear[i]) { px[i] = 0; continue; }
                int x = i % w, y = i / w;
                bool edge = (x > 0 && clear[i - 1]) || (x < w - 1 && clear[i + 1]) || (y > 0 && clear[i - w]) || (y < h - 1 && clear[i + w]);
                if (edge && light(i) > 200) px[i] = (px[i] & 0xFFFFFF) | (110 << 24);
            }
            System.Runtime.InteropServices.Marshal.Copy(px, 0, data.Scan0, px.Length);
            image.UnlockBits(data);
            return image;
        }
    }

    public static Rectangle Bounds(Bitmap image)
    {
        int left = image.Width, top = image.Height, right = 0, bottom = 0;
        for (int y = 0; y < image.Height; y++)
            for (int x = 0; x < image.Width; x++)
                if (image.GetPixel(x, y).A > 40) { left = Math.Min(left, x); right = Math.Max(right, x); top = Math.Min(top, y); bottom = Math.Max(bottom, y); }
        return Rectangle.FromLTRB(left, top, right + 1, bottom + 1);
    }

    static Graphics Smooth(Bitmap bitmap)
    {
        var g = Graphics.FromImage(bitmap);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        return g;
    }

    static void Glyph(Graphics g, string text, float size, float x, float y, Color color, int alpha)
    {
        using (var font = new Font("Segoe UI Symbol", size, GraphicsUnit.Pixel))
        using (var brush = new SolidBrush(Color.FromArgb(alpha, color))) g.DrawString(text, font, brush, x, y);
    }

    // Tall side panel: gradient, soft glow, scattered notes and hearts, then Miku standing at the bottom.
    public static Bitmap Panel(Bitmap miku, Rectangle figure, int width, int height)
    {
        var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        float s = width / 164f;
        using (var g = Smooth(bitmap))
        {
            using (var fill = new LinearGradientBrush(new Rectangle(0, 0, width, height), Teal, Pink, LinearGradientMode.Vertical)) g.FillRectangle(fill, 0, 0, width, height);
            using (var glow = new GraphicsPath())
            {
                glow.AddEllipse(-width * 0.25f, height * 0.12f, width * 1.5f, height * 0.8f);
                using (var brush = new PathGradientBrush(glow) { CenterColor = Color.FromArgb(170, Color.White), SurroundColors = new[] { Color.FromArgb(0, Color.White) } })
                    g.FillPath(brush, glow);
            }
            Glyph(g, "\u266A", 22 * s, 8 * s, 10 * s, Accent, 150);
            Glyph(g, "\u2661", 18 * s, 128 * s, 26 * s, PinkAccent, 150);
            Glyph(g, "\u273F", 16 * s, 116 * s, 120 * s, PinkAccent, 120);
            Glyph(g, "\u266B", 18 * s, 6 * s, 150 * s, Accent, 110);
            Glyph(g, "\u2661", 13 * s, 20 * s, 262 * s, PinkAccent, 120);
            Glyph(g, "\u266A", 15 * s, 132 * s, 228 * s, Accent, 120);
            float scale = Math.Min((height - 14 * s) / figure.Height, (width - 6 * s) / figure.Width);
            float drawW = figure.Width * scale, drawH = figure.Height * scale;
            g.DrawImage(miku, new RectangleF((width - drawW) / 2, height - drawH - 4 * s, drawW, drawH), figure, GraphicsUnit.Pixel);
        }
        return bitmap;
    }

    // Small corner image: Miku's face in a pink circle with a teal ring.
    public static Bitmap Badge(Bitmap miku, Rectangle face, int width, int height)
    {
        var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var g = Smooth(bitmap))
        {
            g.Clear(Color.White);
            float d = Math.Min(width, height) - 4, x = (width - d) / 2, y = (height - d) / 2;
            using (var circle = new GraphicsPath())
            {
                circle.AddEllipse(x, y, d, d);
                using (var fill = new LinearGradientBrush(new RectangleF(x, y, d, d), Pink, Teal, LinearGradientMode.ForwardDiagonal)) g.FillPath(fill, circle);
                g.SetClip(circle);
                g.DrawImage(miku, new RectangleF(x, y, d, d), face, GraphicsUnit.Pixel);
                g.ResetClip();
                using (var ring = new Pen(Accent, Math.Max(1.5f, d / 30))) g.DrawEllipse(ring, x, y, d, d);
            }
        }
        return bitmap;
    }
}
'@

$outDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$panels = @(@(100, 164, 314), @(125, 205, 392), @(150, 246, 470), @(175, 287, 548), @(200, 328, 628), @(250, 410, 785))
$badges = @(@(100, 55, 58), @(125, 69, 72), @(150, 83, 87), @(175, 97, 101), @(200, 110, 116), @(250, 138, 145))
$targets = @($panels | ForEach-Object { Join-Path $outDir ('toolbox-wizard-' + $_[0] + '.bmp') }) + @($badges | ForEach-Object { Join-Path $outDir ('toolbox-wizard-small-' + $_[0] + '.bmp') })
foreach ($target in $targets) { if (Test-Path -LiteralPath $target) { throw "Refusing to overwrite '$target'. Choose a new -OutputDirectory." } }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$miku = [MikuInstallerArt]::CutOut((Join-Path $PSScriptRoot 'original-miku.jpg'))
$figure = [MikuInstallerArt]::Bounds($miku)
# Her face in the 600x600 original.
$face = New-Object System.Drawing.Rectangle 222, 22, 128, 128
$i = 0
foreach ($p in $panels) { $b = [MikuInstallerArt]::Panel($miku, $figure, $p[1], $p[2]); $b.Save($targets[$i], [System.Drawing.Imaging.ImageFormat]::Bmp); $b.Dispose(); $i++ }
foreach ($p in $badges) { $b = [MikuInstallerArt]::Badge($miku, $face, $p[1], $p[2]); $b.Save($targets[$i], [System.Drawing.Imaging.ImageFormat]::Bmp); $b.Dispose(); $i++ }
$miku.Dispose()
Write-Output ("Wrote " + $targets.Count + " images to " + $outDir)
