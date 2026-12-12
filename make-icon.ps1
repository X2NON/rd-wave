# Draws the app icon (orange tile with a white play triangle) and writes app.ico.
param([string]$Out = (Join-Path $PSScriptRoot 'app.ico'))

Add-Type -AssemblyName System.Drawing

function New-Art([int]$s) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    [single]$m = $s * 0.04
    [single]$w = $s - 2 * $m
    [single]$d = $w * 0.44
    $tile = New-Object System.Drawing.Drawing2D.GraphicsPath
    $tile.AddArc($m, $m, $d, $d, 180, 90)
    $tile.AddArc($m + $w - $d, $m, $d, $d, 270, 90)
    $tile.AddArc($m + $w - $d, $m + $w - $d, $d, $d, 0, 90)
    $tile.AddArc($m, $m + $w - $d, $d, $d, 90, 90)
    $tile.CloseFigure()
    $rect = New-Object System.Drawing.RectangleF(0, 0, $s, $s)
    $top = [System.Drawing.Color]::FromArgb(255, 255, 168, 46)
    $bottom = [System.Drawing.Color]::FromArgb(255, 238, 88, 16)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, $top, $bottom, [single]60)
    $g.FillPath($brush, $tile)

    [single]$cx = $s * 0.535
    [single]$cy = $s * 0.5
    [single]$h = $s * 0.40
    $pts = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF(($cx - $h * 0.42), ($cy - $h * 0.5))),
        (New-Object System.Drawing.PointF(($cx - $h * 0.42), ($cy + $h * 0.5))),
        (New-Object System.Drawing.PointF(($cx + $h * 0.46), $cy))
    )
    $g.FillPolygon([System.Drawing.Brushes]::White, $pts)
    $g.Dispose()
    return $bmp
}

$sizes = 16, 24, 32, 48, 64, 256
$images = New-Object System.Collections.Generic.List[byte[]]
foreach ($s in $sizes) {
    $bmp = New-Art $s
    $ms = New-Object System.IO.MemoryStream
    if ($s -ge 256) {
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    else {
        # Classic 32-bit DIB entry: header, bottom-up BGRA rows, then an empty AND mask.
        $bw = New-Object System.IO.BinaryWriter($ms)
        $bw.Write([int]40); $bw.Write([int]$s); $bw.Write([int]($s * 2))
        $bw.Write([int16]1); $bw.Write([int16]32)
        $bw.Write([int]0); $bw.Write([int]($s * $s * 4))
        $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0); $bw.Write([int]0)
        $area = New-Object System.Drawing.Rectangle(0, 0, $s, $s)
        $data = $bmp.LockBits($area, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $row = New-Object byte[] ($s * 4)
        for ($y = $s - 1; $y -ge 0; $y--) {
            $ptr = [IntPtr]($data.Scan0.ToInt64() + $y * $data.Stride)
            [System.Runtime.InteropServices.Marshal]::Copy($ptr, $row, 0, $s * 4)
            $bw.Write([byte[]]$row)
        }
        $bmp.UnlockBits($data)
        $maskRow = New-Object byte[] ([int]([math]::Floor(($s + 31) / 32)) * 4)
        for ($y = 0; $y -lt $s; $y++) { $bw.Write([byte[]]$maskRow) }
        $bw.Flush()
    }
    $images.Add($ms.ToArray())
    $bmp.Dispose()
}

$fs = [System.IO.File]::Create($Out)
$w = New-Object System.IO.BinaryWriter($fs)
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s = $sizes[$i]
    [byte]$dim = 0
    if ($s -lt 256) { $dim = [byte]$s }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([int16]1); $w.Write([int16]32)
    $w.Write([int]$images[$i].Length); $w.Write([int]$offset)
    $offset += $images[$i].Length
}
foreach ($img in $images) { $w.Write([byte[]]$img) }
$w.Flush()
$fs.Close()
"icon written: $Out ($((Get-Item $Out).Length) bytes)"
