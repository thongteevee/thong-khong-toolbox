[CmdletBinding()]
param(
    [string]$OutputDirectory = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$outDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath $outDir -PathType Leaf) {
    throw "OutputDirectory '$outDir' is a file, expected a directory."
}
if (-not (Test-Path -LiteralPath $outDir -PathType Container)) {
    New-Item -ItemType Directory -Path $outDir | Out-Null
}

$wizardSpecs = @(
    @{ Name = 'wizard-100.bmp'; Width = 164; Height = 314 }
    @{ Name = 'wizard-125.bmp'; Width = 205; Height = 392 }
    @{ Name = 'wizard-150.bmp'; Width = 246; Height = 470 }
    @{ Name = 'wizard-175.bmp'; Width = 287; Height = 548 }
    @{ Name = 'wizard-200.bmp'; Width = 328; Height = 628 }
    @{ Name = 'wizard-250.bmp'; Width = 410; Height = 785 }
)

$wizardSmallSpecs = @(
    @{ Name = 'wizard-small-100.bmp'; Width = 55;  Height = 58 }
    @{ Name = 'wizard-small-125.bmp'; Width = 69;  Height = 72 }
    @{ Name = 'wizard-small-150.bmp'; Width = 83;  Height = 87 }
    @{ Name = 'wizard-small-175.bmp'; Width = 97;  Height = 101 }
    @{ Name = 'wizard-small-200.bmp'; Width = 110; Height = 116 }
    @{ Name = 'wizard-small-250.bmp'; Width = 138; Height = 145 }
)

$allTargets = @(
    ($wizardSpecs | ForEach-Object { Join-Path $outDir $_.Name })
    ($wizardSmallSpecs | ForEach-Object { Join-Path $outDir $_.Name })
    (Join-Path $outDir 'Roundtable.ico')
    (Join-Path $outDir 'roundtable-logo.png')
)

foreach ($target in $allTargets) {
    if (Test-Path -LiteralPath $target) {
        throw "Refusing to overwrite existing file '$target'. Specify a fresh -OutputDirectory."
    }
}

$colorBgDark     = [System.Drawing.Color]::FromArgb(255, 0x0d, 0x11, 0x17) # #0d1117
$colorCardDark   = [System.Drawing.Color]::FromArgb(255, 0x10, 0x15, 0x1c) # subtle inner card
$colorCardBorder = [System.Drawing.Color]::FromArgb(255, 0x26, 0x2c, 0x36) # subtle rounded frame border
$colorTableFill  = [System.Drawing.Color]::FromArgb(255, 0x16, 0x1b, 0x22) # #161b22
$colorRingBlue   = [System.Drawing.Color]::FromArgb(255, 0x58, 0xa6, 0xff) # #58a6ff
$colorSeatBlue   = [System.Drawing.Color]::FromArgb(255, 0x58, 0xa6, 0xff) # #58a6ff
$colorSeatPurple = [System.Drawing.Color]::FromArgb(255, 0xa3, 0x71, 0xf7) # #a371f7
$colorSeatGreen  = [System.Drawing.Color]::FromArgb(255, 0x3f, 0xb9, 0x50) # #3fb950
$colorTextLight  = [System.Drawing.Color]::FromArgb(255, 0xe6, 0xed, 0xf3) # #e6edf3

function Set-HighQualityGraphics {
    param([System.Drawing.Graphics]$Graphics)
    $Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $Graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $Graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
}

function New-RoundedRectPath {
    param(
        [float]$X,
        [float]$Y,
        [float]$Width,
        [float]$Height,
        [float]$Radius
    )
    $d = [float][Math]::Min($Radius * 2.0, [Math]::Min($Width, $Height))
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $Width - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $Width - $d, $Y + $Height - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $Height - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Draw-RoundtableMotif {
    param(
        [System.Drawing.Graphics]$Graphics,
        [float]$CenterX,
        [float]$CenterY,
        [float]$Size
    )

    $tableRadius = [float]($Size * 0.235)
    $ringWidth   = [float][Math]::Max(1.25, $Size * 0.048)
    $orbitRadius = [float]($Size * 0.375)
    $seatRadius  = [float][Math]::Max(1.1, $Size * 0.092)

    $tableBrush = New-Object System.Drawing.SolidBrush $colorTableFill
    $ringPen    = New-Object System.Drawing.Pen $colorRingBlue, $ringWidth
    try {
        $Graphics.FillEllipse(
            $tableBrush,
            [float]($CenterX - $tableRadius),
            [float]($CenterY - $tableRadius),
            [float]($tableRadius * 2.0),
            [float]($tableRadius * 2.0)
        )
        $Graphics.DrawEllipse(
            $ringPen,
            [float]($CenterX - $tableRadius),
            [float]($CenterY - $tableRadius),
            [float]($tableRadius * 2.0),
            [float]($tableRadius * 2.0)
        )
    } finally {
        $ringPen.Dispose()
        $tableBrush.Dispose()
    }

    $seats = @(
        @{ AngleDeg = -90.0; Color = $colorSeatBlue }
        @{ AngleDeg =  30.0; Color = $colorSeatPurple }
        @{ AngleDeg = 150.0; Color = $colorSeatGreen }
    )

    foreach ($seat in $seats) {
        $rad = $seat.AngleDeg * [Math]::PI / 180.0
        $sx = [float]($CenterX + $orbitRadius * [Math]::Cos($rad))
        $sy = [float]($CenterY + $orbitRadius * [Math]::Sin($rad))
        $seatBrush = New-Object System.Drawing.SolidBrush $seat.Color
        try {
            $Graphics.FillEllipse(
                $seatBrush,
                [float]($sx - $seatRadius),
                [float]($sy - $seatRadius),
                [float]($seatRadius * 2.0),
                [float]($seatRadius * 2.0)
            )
        } finally {
            $seatBrush.Dispose()
        }
    }
}

function New-WordmarkFont {
    param([float]$PixelSize)
    try {
        return New-Object System.Drawing.Font('Segoe UI Semibold', $PixelSize, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    } catch {
        return New-Object System.Drawing.Font('Segoe UI', $PixelSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    }
}

function Save-ImageCreateNew {
    param(
        [System.Drawing.Image]$Image,
        [string]$Path,
        [System.Drawing.Imaging.ImageFormat]$Format
    )
    $fs = New-Object System.IO.FileStream $Path, ([System.IO.FileMode]::CreateNew), ([System.IO.FileAccess]::Write), ([System.IO.FileShare]::None)
    try {
        $Image.Save($fs, $Format)
    } finally {
        $fs.Dispose()
    }
}

function Write-WizardLargeBmp {
    param(
        [string]$Path,
        [int]$Width,
        [int]$Height
    )

    $bmp = New-Object System.Drawing.Bitmap $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        Set-HighQualityGraphics -Graphics $g
        $g.Clear($colorBgDark)

        # Generous rounded inner card frame for depth on #0d1117 background.
        $pad = [float]($Width * 0.08)
        $cardPath = New-RoundedRectPath -X $pad -Y $pad -Width ($Width - 2.0 * $pad) -Height ($Height - 2.0 * $pad) -Radius ([float]($Width * 0.12))
        $cardBrush = New-Object System.Drawing.SolidBrush $colorCardDark
        $cardPen   = New-Object System.Drawing.Pen $colorCardBorder, ([float][Math]::Max(1.0, $Width * 0.007))
        try {
            $g.FillPath($cardBrush, $cardPath)
            $g.DrawPath($cardPen, $cardPath)
        } finally {
            $cardPen.Dispose()
            $cardBrush.Dispose()
            $cardPath.Dispose()
        }

        $cx = [float]($Width / 2.0)
        $cy = [float]($Height * 0.35)
        $motifSize = [float]($Width * 0.62)
        Draw-RoundtableMotif -Graphics $g -CenterX $cx -CenterY $cy -Size $motifSize

        $fontSize = [float]($Width * 0.122)
        $font = New-WordmarkFont -PixelSize $fontSize
        $textBrush = New-Object System.Drawing.SolidBrush $colorTextLight
        $sf = New-Object System.Drawing.StringFormat
        $sf.Alignment = [System.Drawing.StringAlignment]::Center
        $sf.LineAlignment = [System.Drawing.StringAlignment]::Near
        try {
            $textY = [float]($cy + $motifSize * 0.56)
            $layoutRect = New-Object System.Drawing.RectangleF 0.0, $textY, ([float]$Width), ([float]($Height - $textY))
            $g.DrawString('Roundtable', $font, $textBrush, $layoutRect, $sf)
        } finally {
            $sf.Dispose()
            $textBrush.Dispose()
            $font.Dispose()
        }

        Save-ImageCreateNew -Image $bmp -Path $Path -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

function Write-WizardSmallBmp {
    param(
        [string]$Path,
        [int]$Width,
        [int]$Height
    )

    $bmp = New-Object System.Drawing.Bitmap $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        Set-HighQualityGraphics -Graphics $g
        $g.Clear($colorBgDark)

        $motifSize = [float]([Math]::Min($Width, $Height) * 0.84)
        Draw-RoundtableMotif -Graphics $g -CenterX ([float]($Width / 2.0)) -CenterY ([float]($Height / 2.0)) -Size $motifSize

        Save-ImageCreateNew -Image $bmp -Path $Path -Format ([System.Drawing.Imaging.ImageFormat]::Bmp)
    } finally {
        $g.Dispose()
        $bmp.Dispose()
    }
}

function New-DiscIconBitmap {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap $Size, $Size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        Set-HighQualityGraphics -Graphics $g
        $g.Clear([System.Drawing.Color]::Transparent)

        $margin = [float][Math]::Max(0.5, $Size * 0.03)
        $discDiam = [float]($Size - 2.0 * $margin)
        $discBrush = New-Object System.Drawing.SolidBrush $colorBgDark
        $rimWidth = [float][Math]::Max(0.8, $Size * 0.022)
        $rimPen = New-Object System.Drawing.Pen $colorCardBorder, $rimWidth
        try {
            $g.FillEllipse($discBrush, $margin, $margin, $discDiam, $discDiam)
            if ($Size -ge 24) {
                $g.DrawEllipse($rimPen, $margin, $margin, $discDiam, $discDiam)
            }
        } finally {
            $rimPen.Dispose()
            $discBrush.Dispose()
        }

        $center = [float]($Size / 2.0)
        Draw-RoundtableMotif -Graphics $g -CenterX $center -CenterY $center -Size ([float]($Size * 0.82))
        return $bmp
    } catch {
        $bmp.Dispose()
        throw
    } finally {
        $g.Dispose()
    }
}

function Convert-BitmapToIcoDibBytes {
    param([System.Drawing.Bitmap]$Bitmap)

    $w = $Bitmap.Width
    $h = $Bitmap.Height
    $andStride = [int]([Math]::Floor(($w + 31) / 32) * 4)
    $andMask = New-Object byte[] ($andStride * $h)

    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter $ms
    try {
        # BITMAPINFOHEADER (40 bytes); biHeight = 2*h for XOR + AND masks in ICO format.
        $bw.Write([uint32]40)
        $bw.Write([int32]$w)
        $bw.Write([int32]($h * 2))
        $bw.Write([uint16]1)
        $bw.Write([uint16]32)
        $bw.Write([uint32]0)
        $bw.Write([uint32]0)
        $bw.Write([int32]0)
        $bw.Write([int32]0)
        $bw.Write([uint32]0)
        $bw.Write([uint32]0)

        for ($y = $h - 1; $y -ge 0; $y--) {
            $bottomRow = ($h - 1) - $y
            $andRowOffset = $bottomRow * $andStride
            for ($x = 0; $x -lt $w; $x++) {
                $c = $Bitmap.GetPixel($x, $y)
                $bw.Write([byte]$c.B)
                $bw.Write([byte]$c.G)
                $bw.Write([byte]$c.R)
                $bw.Write([byte]$c.A)
                if ($c.A -eq 0) {
                    $byteIndex = $andRowOffset + [int][Math]::Floor($x / 8)
                    $bitMask = [byte](1 -shl (7 - ($x % 8)))
                    $andMask[$byteIndex] = [byte]($andMask[$byteIndex] -bor $bitMask)
                }
            }
        }

        $bw.Write([byte[]]$andMask)
        $bw.Flush()
        return ,$ms.ToArray()
    } finally {
        $bw.Dispose()
        $ms.Dispose()
    }
}

function Convert-BitmapToPngBytes {
    param([System.Drawing.Bitmap]$Bitmap)
    $ms = New-Object System.IO.MemoryStream
    try {
        $Bitmap.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        return ,$ms.ToArray()
    } finally {
        $ms.Dispose()
    }
}

function Write-MultiSizeIco {
    param(
        [string]$Path,
        [int[]]$Sizes
    )

    $entries = @()
    foreach ($sz in $Sizes) {
        $bmp = New-DiscIconBitmap -Size $sz
        try {
            if ($sz -ge 256) {
                [byte[]]$payload = Convert-BitmapToPngBytes -Bitmap $bmp
            } else {
                [byte[]]$payload = Convert-BitmapToIcoDibBytes -Bitmap $bmp
            }
            $entries += @{ Size = $sz; Data = $payload }
        } finally {
            $bmp.Dispose()
        }
    }

    $fs = New-Object System.IO.FileStream $Path, ([System.IO.FileMode]::CreateNew), ([System.IO.FileAccess]::Write), ([System.IO.FileShare]::None)
    $bw = New-Object System.IO.BinaryWriter $fs
    try {
        # ICONDIR (6 bytes)
        $bw.Write([uint16]0)
        $bw.Write([uint16]1)
        $bw.Write([uint16]$entries.Count)

        $offset = 6 + (16 * $entries.Count)
        foreach ($entry in $entries) {
            $dimByte = if ($entry.Size -ge 256) { [byte]0 } else { [byte]$entry.Size }
            $bw.Write($dimByte)
            $bw.Write($dimByte)
            $bw.Write([byte]0)
            $bw.Write([byte]0)
            $bw.Write([uint16]1)
            $bw.Write([uint16]32)
            $bw.Write([uint32]$entry.Data.Length)
            $bw.Write([uint32]$offset)
            $offset += $entry.Data.Length
        }

        foreach ($entry in $entries) {
            $bw.Write([byte[]]$entry.Data)
        }
        $bw.Flush()
    } finally {
        $bw.Dispose()
        $fs.Dispose()
    }
}

foreach ($spec in $wizardSpecs) {
    Write-WizardLargeBmp -Path (Join-Path $outDir $spec.Name) -Width $spec.Width -Height $spec.Height
}

foreach ($spec in $wizardSmallSpecs) {
    Write-WizardSmallBmp -Path (Join-Path $outDir $spec.Name) -Width $spec.Width -Height $spec.Height
}

Write-MultiSizeIco -Path (Join-Path $outDir 'Roundtable.ico') -Sizes @(16, 24, 32, 48, 64, 256)

$logoBmp = New-DiscIconBitmap -Size 512
try {
    Save-ImageCreateNew -Image $logoBmp -Path (Join-Path $outDir 'roundtable-logo.png') -Format ([System.Drawing.Imaging.ImageFormat]::Png)
} finally {
    $logoBmp.Dispose()
}

Write-Host "Generated Roundtable artwork in $outDir"
