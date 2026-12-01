# Generate the short English and Mandarin acceptance samples with Windows SAPI.
# Text comes from samples/en.txt and samples/zh.txt (UTF-8) so this file stays ASCII.
Add-Type -AssemblyName System.Speech

$root = Join-Path $PSScriptRoot "..\samples"
$root = [IO.Path]::GetFullPath($root)
New-Item -ItemType Directory -Force -Path $root | Out-Null

function Speak-ToFile([string]$voice, [string]$text, [string]$path) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice($voice)
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Stereo)
  $s.SetOutputToWaveFile($path, $fmt)
  $s.Speak($text)
  $s.Dispose()
  Write-Host "wrote $path"
}

$enText = [IO.File]::ReadAllText((Join-Path $root "en.txt"), [Text.Encoding]::UTF8).Trim()
$zhText = [IO.File]::ReadAllText((Join-Path $root "zh.txt"), [Text.Encoding]::UTF8).Trim()

$enWav = Join-Path $root "en.wav"
$zhWav = Join-Path $root "zh.wav"
Speak-ToFile "Microsoft Zira Desktop" $enText $enWav
Speak-ToFile "Microsoft Huihui Desktop" $zhText $zhWav

& ffmpeg -hide_banner -loglevel error -y -i $enWav -c:a aac -b:a 96k (Join-Path $root "en.m4a")
if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for en.wav" }
& ffmpeg -hide_banner -loglevel error -y -i $zhWav -c:a aac -b:a 96k (Join-Path $root "zh.m4a")
if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for zh.wav" }

Remove-Item $enWav, $zhWav
# A small deliberately damaged file for the error path.
$broken = New-Object byte[] 2048
for ($i = 0; $i -lt $broken.Length; $i++) { $broken[$i] = ($i * 37) % 256 }
[IO.File]::WriteAllBytes((Join-Path $root "broken.mp3"), $broken)

Get-ChildItem $root | Select-Object Name, Length
