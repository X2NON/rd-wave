# Draws the RD Wave mark (night-blue tile, two ribbons of light, a star) as Android launcher
# PNGs and a Windows .ico for the Desktop shortcut.
$root = $PSScriptRoot
Add-Type -AssemblyName System.Drawing

function New-Wave([int]$s, [bool]$round) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    [single]$m = $s * 0.03
    [single]$w = $s - 2 * $m
    $tile = New-Object System.Drawing.Drawing2D.GraphicsPath
    if ($round) { $tile.AddEllipse($m, $m, $w, $w) }
    else {
        [single]$d = $w * 0.42
        $tile.AddArc($m, $m, $d, $d, 180, 90); $tile.AddArc($m + $w - $d, $m, $d, $d, 270, 90)
        $tile.AddArc($m + $w - $d, $m + $w - $d, $d, $d, 0, 90); $tile.AddArc($m, $m + $w - $d, $d, $d, 90, 90)
        $tile.CloseFigure()
    }
    $rect = New-Object System.Drawing.RectangleF(0, 0, $s, $s)
    $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(255, 20, 64, 140), [System.Drawing.Color]::FromArgb(255, 4, 10, 28), [single]70)
    $g.FillPath($bg, $tile)
    $g.SetClip($tile)
    foreach ($ribbon in @(@(0.58, 1.0, 0.075), @(0.70, 0.45, 0.05))) {
        [single]$base = $ribbon[0]; [single]$alpha = $ribbon[1]; [single]$width = $ribbon[2]
        $pts = New-Object 'System.Collections.Generic.List[System.Drawing.PointF]'
        for ($i = 0; $i -le 48; $i++) {
            [single]$x = $s * ($i / 48.0)
            [single]$y = $s * ($base + 0.09 * [Math]::Sin(($i / 48.0) * 6.283 * 0.9 + 0.6))
            $pts.Add((New-Object System.Drawing.PointF($x, $y)))
        }
        $glow = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb([int](70 * $alpha), 255, 255, 255), [single]($s * $width * 2.2))
        $glow.LineJoin = 'Round'; $glow.StartCap = 'Round'; $glow.EndCap = 'Round'
        $g.DrawCurve($glow, $pts.ToArray())
        $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb([int](255 * $alpha), 255, 255, 255), [single]($s * $width * 0.55))
        $pen.LineJoin = 'Round'; $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
        $g.DrawCurve($pen, $pts.ToArray())
    }
    [single]$r = $s * 0.06
    $halo = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(70, 255, 255, 255))
    $g.FillEllipse($halo, $s * 0.70 - $r * 2, $s * 0.28 - $r * 2, $r * 4, $r * 4)
    $g.FillEllipse([System.Drawing.Brushes]::White, $s * 0.70 - $r, $s * 0.28 - $r, $r * 2, $r * 2)
    $g.Dispose()
    return $bmp
}

# Android launcher icons
$densities = @{ 'mdpi' = 48; 'hdpi' = 72; 'xhdpi' = 96; 'xxhdpi' = 144; 'xxxhdpi' = 192 }
foreach ($k in $densities.Keys) {
    $dir = Join-Path $root "android\res\mipmap-$k"
    New-Item -ItemType Directory -Force $dir | Out-Null
    $b = New-Wave $densities[$k] $false
    $b.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $b.Dispose()
}

# Windows icon (PNG-compressed entries, which Windows Vista and later read)
$sizes = 16, 24, 32, 48, 64, 256
$images = foreach ($s in $sizes) {
    $b = New-Wave $s $false
    $ms = New-Object System.IO.MemoryStream
    $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $b.Dispose()
    , $ms.ToArray()
}
$out = Join-Path $root 'wave.ico'
$fs = [System.IO.File]::Create($out)
$w = New-Object System.IO.BinaryWriter($fs)
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    [byte]$dim = 0
    if ($sizes[$i] -lt 256) { $dim = [byte]$sizes[$i] }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([int16]1); $w.Write([int16]32); $w.Write([int]$images[$i].Length); $w.Write([int]$offset)
    $offset += $images[$i].Length
}
foreach ($img in $images) { $w.Write([byte[]]$img) }
$w.Flush(); $fs.Close()

# a large preview, for looking at
$p = New-Wave 512 $false
$p.Save((Join-Path $root 'android\icon-preview.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$p.Dispose()
"icons written: android\res\mipmap-*\ic_launcher.png, wave.ico"
