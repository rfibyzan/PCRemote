# Renders every PC Remote icon from one cursor shape (shadcn zinc, 2026-12-06;
# source: docs/mockups/redesign-shadcn-icon.svg). Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File tools\icons\make-icons.ps1
# App icon = plain #09090b tile + plain #fafafa cursor. Tray / title bar = the
# cursor alone (white for a dark taskbar, black for a light one).
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Bg = [System.Drawing.Color]::FromArgb(255, 9, 9, 11)
$Fg = [System.Drawing.Color]::FromArgb(255, 250, 250, 250)
$Line = [System.Drawing.Color]::FromArgb(255, 39, 39, 42)

# Cursor outline in a 232 x 232 box (the SVG path, translated by -140,-140).
$Cursor = @(
  @("M", 0.557, 9.44),
  @("C", -0.545, 6.896, 0.019, 3.938, 1.978, 1.978),
  @("C", 3.938, 0.019, 6.896, -0.545, 9.44, 0.557),
  @("L", 227.752, 89.246),
  @("C", 230.474, 90.355, 232.18, 93.084, 231.985, 96.017),
  @("C", 231.79, 98.95, 229.738, 101.429, 226.892, 102.168),
  @("L", 143.333, 123.726),
  @("C", 133.718, 126.198, 126.204, 133.696, 123.712, 143.306),
  @("L", 102.168, 226.892),
  @("C", 101.429, 229.738, 98.95, 231.79, 96.017, 231.985),
  @("C", 93.084, 232.18, 90.355, 230.474, 89.246, 227.752),
  @("L", 0.557, 9.44)
)

# Cursor path scaled so its 232 box is $size px with the top-left at ($x,$y).
function New-CursorPath([double]$x, [double]$y, [double]$size) {
  $k = $size / 232.0
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $cx = 0.0; $cy = 0.0
  foreach ($c in $Cursor) {
    $pt = { param($i) New-Object System.Drawing.PointF([single]($x + $c[$i] * $k), [single]($y + $c[$i + 1] * $k)) }
    switch ($c[0]) {
      "M" { $cx = $c[1]; $cy = $c[2] }
      "L" {
        $p.AddLine([single]($x + $cx * $k), [single]($y + $cy * $k), [single]($x + $c[1] * $k), [single]($y + $c[2] * $k))
        $cx = $c[1]; $cy = $c[2]
      }
      "C" {
        $p.AddBezier((New-Object System.Drawing.PointF([single]($x + $cx * $k), [single]($y + $cy * $k))), (& $pt 1), (& $pt 3), (& $pt 5))
        $cx = $c[5]; $cy = $c[6]
      }
    }
  }
  $p.CloseFigure()
  return $p
}

function New-RoundRect([double]$x, [double]$y, [double]$w, [double]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [single](2 * $r)
  $p.AddArc([single]$x, [single]$y, $d, $d, 180, 90)
  $p.AddArc([single]($x + $w - $d), [single]$y, $d, $d, 270, 90)
  $p.AddArc([single]($x + $w - $d), [single]($y + $w - $d), $d, $d, 0, 90)
  $p.AddArc([single]$x, [single]($y + $w - $d), $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function New-Canvas([int]$n) {
  $b = New-Object System.Drawing.Bitmap($n, $n, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  return @($b, $g)
}

# kind: tile (rounded tile, like the mockup), bordered (tile + 1/512 line
# for dark backgrounds), square (full bleed, OS masks it), glyph (cursor only,
# $color), fg (adaptive foreground: cursor in the 72/108 visible area), bg.
function New-Icon([int]$n, [string]$kind, $color) {
  $b, $g = New-Canvas $n
  $s = $n / 512.0
  switch ($kind) {
    { $_ -in "tile", "bordered" } {
      $rr = New-RoundRect 0 0 $n (112 * $s)
      $g.FillPath((New-Object System.Drawing.SolidBrush($Bg)), $rr)
      if ($kind -eq "bordered") {
        $w = [Math]::Max(1.0, 2 * $s)
        $in = New-RoundRect ($w / 2) ($w / 2) ($n - $w) (112 * $s - $w / 2)
        $g.DrawPath((New-Object System.Drawing.Pen($Line, [single]$w)), $in)
      }
      $g.FillPath((New-Object System.Drawing.SolidBrush($Fg)), (New-CursorPath (140 * $s) (140 * $s) (232 * $s)))
    }
    "square" {
      $g.Clear($Bg)
      $g.FillPath((New-Object System.Drawing.SolidBrush($Fg)), (New-CursorPath (140 * $s) (140 * $s) (232 * $s)))
    }
    "glyph" {
      # Small sizes: cursor fills the canvas minus a 1/16 margin.
      $m = $n / 16.0
      $g.FillPath((New-Object System.Drawing.SolidBrush($color)), (New-CursorPath $m $m ($n - 2 * $m)))
    }
    "fg" {
      $vis = $n * 72.0 / 108.0
      $size = $vis * 232.0 / 512.0
      $o = ($n - $size) / 2
      $g.FillPath((New-Object System.Drawing.SolidBrush($Fg)), (New-CursorPath $o $o $size))
    }
    "bg" { $g.Clear($Bg) }
  }
  $g.Dispose()
  return $b
}

function Save-Png($bmp, [string]$rel) {
  $path = Join-Path $root $rel
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Host "wrote $rel"
}

# 32-bit BGRA DIB entry (bottom-up, empty AND mask): what .NET Framework's
# Icon.ToBitmap can read, unlike PNG entries below 256 px.
function Get-DibBytes($bmp) {
  $n = $bmp.Width
  $rect = New-Object System.Drawing.Rectangle(0, 0, $n, $n)
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $px = New-Object byte[] ($n * $n * 4)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $px, 0, $px.Length)
  $bmp.UnlockBits($data)
  $ms = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter($ms)
  $w.Write([uint32]40); $w.Write([int32]$n); $w.Write([int32](2 * $n))
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]0)
  $w.Write([uint32]($n * $n * 4)); $w.Write([int32]0); $w.Write([int32]0)
  $w.Write([uint32]0); $w.Write([uint32]0)
  for ($row = $n - 1; $row -ge 0; $row--) { $w.Write($px, $row * $n * 4, $n * 4) }
  $maskRow = [Math]::Ceiling($n / 32.0) * 4
  $w.Write((New-Object byte[] ($maskRow * $n)))
  $w.Flush()
  return , $ms.ToArray()
}

# .ico: DIB entries, PNG for 256 px (Vista+ format).
function Save-Ico([string]$rel, [int[]]$sizes, [scriptblock]$make) {
  $pngs = foreach ($n in $sizes) {
    $bmp = & $make $n
    if ($n -ge 256) {
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $bytes = $ms.ToArray()
    } else {
      $bytes = Get-DibBytes $bmp
    }
    $bmp.Dispose()
    , $bytes
  }
  $out = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter($out)
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $n = $sizes[$i]; $dim = if ($n -ge 256) { 0 } else { $n }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]$pngs[$i].Length); $w.Write([uint32]$offset)
    $offset += $pngs[$i].Length
  }
  foreach ($p in $pngs) { $w.Write($p) }
  $w.Flush()
  [System.IO.File]::WriteAllBytes((Join-Path $root $rel), $out.ToArray())
  Write-Host "wrote $rel"
}

$appSizes = 16, 20, 24, 32, 40, 48, 64, 128, 256
$glyphSizes = 16, 20, 24, 32, 40, 48, 64

# Phone (Expo): icon = full-bleed square (iOS/legacy launchers mask it);
# adaptive = cursor foreground on a plain #09090b layer; splash and web
# favicon sit on a dark page, so the tile gets its 1 px border.
Save-Png (New-Icon 1024 "square") "mobile\assets\icon.png"
Save-Png (New-Icon 1024 "fg") "mobile\assets\adaptive-icon.png"
Save-Png (New-Icon 1024 "bg") "mobile\assets\adaptive-bg.png"
Save-Png (New-Icon 1024 "bordered") "mobile\assets\splash-icon.png"
Save-Png (New-Icon 48 "bordered") "mobile\assets\favicon.png"

# PC: exe, shortcuts, dashboard favicon, autostart helper.
Save-Ico "runtime\agent\icon.ico" $appSizes { param($n) New-Icon $n "tile" }
Save-Ico "runtime\agent\autostart\PCRemoteStart.ico" $appSizes { param($n) New-Icon $n "tile" }
# Tray + dashboard title bar: cursor only.
Save-Ico "runtime\agent\tray-white.ico" $glyphSizes { param($n) New-Icon $n "glyph" $Fg }
Save-Ico "runtime\agent\tray-black.ico" $glyphSizes { param($n) New-Icon $n "glyph" $Bg }
