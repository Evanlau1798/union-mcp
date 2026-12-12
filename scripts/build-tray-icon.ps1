# Rasterize the dashboard's single-colour, filled SVG paths with Windows' built-in WPF.
param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Output)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, WindowsBase
[xml]$doc = Get-Content -LiteralPath $Source -Raw -Encoding UTF8
$paths = @($doc.GetElementsByTagName('path') | ForEach-Object { [Windows.Media.Geometry]::Parse($_.d) })
if (!$paths.Count -or $doc.svg.viewBox -ne '0 0 64 64') { throw 'Expected a 64-unit path icon' }

$background = [Windows.Media.BrushConverter]::new().ConvertFromString($doc.svg.rect.fill)
$radius = [double]$doc.svg.rect.rx
$foreground = [Windows.Media.BrushConverter]::new().ConvertFromString($doc.svg.g.fill)

# Native icon groups accept PNG frames. Render each at its final DPI to avoid blurred edges.
$sizes = 16, 20, 24, 32, 40, 48, 64, 128, 256
$images = foreach ($size in $sizes) {
    $visual = New-Object Windows.Media.DrawingVisual
    $context = $visual.RenderOpen()
    $scale = $size / 64.0
    $context.PushTransform([Windows.Media.ScaleTransform]::new($scale, $scale))
    $context.DrawRoundedRectangle($background, $null, [Windows.Rect]::new(0, 0, 64, 64), $radius, $radius)
    foreach ($path in $paths) { $context.DrawGeometry($foreground, $null, $path) }
    $context.Pop()
    $context.Close()
    $frame = [Windows.Media.Imaging.RenderTargetBitmap]::new($size, $size, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
    $frame.Render($visual)
    $png = New-Object Windows.Media.Imaging.PngBitmapEncoder
    $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($frame))
    $stream = New-Object IO.MemoryStream
    $png.Save($stream)
    ,$stream.ToArray()
    $stream.Dispose()
}

$writer = [IO.BinaryWriter]::new([IO.File]::Create($Output))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Length)
    $offset = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
        $dimension = [byte]($sizes[$i] % 256)
        $writer.Write([byte[]]@($dimension, $dimension, 0, 0))
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$images[$i].Length)
        $writer.Write([uint32]$offset)
        $offset += $images[$i].Length
    }
    foreach ($image in $images) { $writer.Write([byte[]]$image) }
} finally { $writer.Dispose() }
