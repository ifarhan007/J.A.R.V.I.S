# Builds JARVIS.exe — the double-click launcher — and its icon.
#
#   powershell -ExecutionPolicy Bypass -File app\build.ps1
#
# Uses only what Windows already has: the C# compiler in the .NET Framework,
# and System.Drawing to paint the icon. Add -Shortcuts to also put a shortcut
# on the Desktop and in the Start menu.

param([switch]$Shortcuts)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
Add-Type -AssemblyName System.Drawing

# -- the icon: the reactor, drawn at each size Windows asks for -------------

function New-Reactor([int]$size) {
  $bmp = New-Object Drawing.Bitmap $size, $size, ([Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([Drawing.Color]::Transparent)
  $s = $size / 256.0
  $blue = [Drawing.Color]::FromArgb(31, 182, 255)
  $back = New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(1, 8, 17))
  $g.FillEllipse($back, 6 * $s, 6 * $s, 244 * $s, 244 * $s)
  $pen = New-Object Drawing.Pen $blue, ([Math]::Max(1.2, 12 * $s))
  $g.DrawEllipse($pen, 22 * $s, 22 * $s, 212 * $s, 212 * $s)
  $arc = New-Object Drawing.Pen ([Drawing.Color]::FromArgb(201, 238, 255)), ([Math]::Max(1.2, 16 * $s))
  $arc.StartCap = 'Round'; $arc.EndCap = 'Round'
  $g.DrawArc($arc, 58 * $s, 58 * $s, 140 * $s, 140 * $s, 270, 90)
  $g.DrawArc($arc, 58 * $s, 58 * $s, 140 * $s, 140 * $s, 90, 90)
  $core = New-Object Drawing.SolidBrush $blue
  $g.FillEllipse($core, 92 * $s, 92 * $s, 72 * $s, 72 * $s)
  $g.FillEllipse([Drawing.Brushes]::White, 112 * $s, 112 * $s, 32 * $s, 32 * $s)
  $g.Dispose()
  return $bmp
}

# An .ico is a small directory followed by one bitmap per size. Each bitmap is
# stored upside down with its height doubled, followed by a transparency mask
# that 32-bit icons leave empty.
function Get-IconImage([Drawing.Bitmap]$bmp) {
  $n = $bmp.Width
  $ms = New-Object IO.MemoryStream
  $w = New-Object IO.BinaryWriter $ms
  $w.Write([int]40); $w.Write([int]$n); $w.Write([int]($n * 2)); $w.Write([int16]1); $w.Write([int16]32)
  $w.Write([int]0); $w.Write([int]0); $w.Write([int]0); $w.Write([int]0); $w.Write([int]0); $w.Write([int]0)
  $rect = New-Object Drawing.Rectangle 0, 0, $n, $n
  $data = $bmp.LockBits($rect, 'ReadOnly', 'Format32bppArgb')
  $row = New-Object byte[] ($n * 4)
  for ($y = $n - 1; $y -ge 0; $y--) {
    [Runtime.InteropServices.Marshal]::Copy([IntPtr]($data.Scan0.ToInt64() + $y * $data.Stride), $row, 0, $row.Length)
    $w.Write($row)
  }
  $bmp.UnlockBits($data)
  $maskRow = [int]([Math]::Ceiling($n / 32.0) * 4)
  $w.Write((New-Object byte[] ($maskRow * $n)))
  $w.Flush()
  return , $ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($size in $sizes) { , (Get-IconImage (New-Reactor $size)) }
$ico = Join-Path $here 'jarvis.ico'
$fs = [IO.File]::Create($ico)
$w = New-Object IO.BinaryWriter $fs
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([int16]1); $w.Write([int16]32); $w.Write([int]$images[$i].Length); $w.Write([int]$offset)
  $offset += $images[$i].Length
}
foreach ($image in $images) { $w.Write($image) }
$w.Close()

# The same reactor for the page itself. A browser app window takes its title-
# bar and taskbar icon from the page, not from JARVIS.exe, so without these
# the running window shows a blank square.
$public = Join-Path $root 'public'
foreach ($size in 32, 192, 512) {
  $png = New-Reactor $size
  $png.Save((Join-Path $public "jarvis-$size.png"), [Drawing.Imaging.ImageFormat]::Png)
  $png.Dispose()
}

# -- the program ------------------------------------------------------------

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'The .NET Framework C# compiler was not found.' }

$exe = Join-Path $root 'JARVIS.exe'
& $csc /nologo /target:winexe /optimize+ "/out:$exe" "/win32icon:$ico" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll (Join-Path $here 'Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw "The launcher did not compile (exit $LASTEXITCODE)." }
"Built $exe"

# -- shortcuts --------------------------------------------------------------

if ($Shortcuts) {
  $shell = New-Object -ComObject WScript.Shell
  $places = @(
    [Environment]::GetFolderPath('Desktop'),
    (Join-Path ([Environment]::GetFolderPath('Programs')) '')
  )
  foreach ($place in $places) {
    $link = $shell.CreateShortcut((Join-Path $place 'J.A.R.V.I.S..lnk'))
    $link.TargetPath = $exe
    $link.WorkingDirectory = $root
    $link.IconLocation = "$exe,0"
    $link.Description = 'J.A.R.V.I.S.'
    $link.Save()
    "Shortcut: $($link.FullName)"
  }
}
