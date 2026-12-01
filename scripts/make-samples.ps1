# Generate the short and long acceptance samples with Windows SAPI.
# Text comes from samples/*.txt (UTF-8) so this file stays ASCII.
# The text was written for this project and may be redistributed with it.
Add-Type -AssemblyName System.Speech

$root = Join-Path $PSScriptRoot "..\samples"
$root = [IO.Path]::GetFullPath($root)
New-Item -ItemType Directory -Force -Path $root | Out-Null

function Speak-ToM4a([string]$voice, [string]$textFile, [string]$baseName, [int]$rate = 0) {
  $text = [IO.File]::ReadAllText((Join-Path $root $textFile), [Text.Encoding]::UTF8).Trim()
  $wav = Join-Path $root "$baseName.wav"
  $m4a = Join-Path $root "$baseName.m4a"
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice($voice)
  $s.Rate = $rate
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Stereo)
  $s.SetOutputToWaveFile($wav, $fmt)
  $s.Speak($text)
  $s.Dispose()
  & ffmpeg -hide_banner -loglevel error -y -i $wav -c:a aac -b:a 96k $m4a
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed for $wav" }
  Remove-Item $wav
  Write-Host "wrote $m4a"
}

Speak-ToM4a "Microsoft Zira Desktop" "en.txt" "en"
Speak-ToM4a "Microsoft Huihui Desktop" "zh.txt" "zh"
Speak-ToM4a "Microsoft Zira Desktop" "en3.txt" "en3"
Speak-ToM4a "Microsoft Zira Desktop" "long-en.txt" "long-en"
Speak-ToM4a "Microsoft Zira Desktop" "harbor-a.txt" "harbor-a"
Speak-ToM4a "Microsoft Zira Desktop" "harbor-b.txt" "harbor-b"

# A small deliberately damaged file for the error path.
$broken = New-Object byte[] 2048
for ($i = 0; $i -lt $broken.Length; $i++) { $broken[$i] = ($i * 37) % 256 }
[IO.File]::WriteAllBytes((Join-Path $root "broken.mp3"), $broken)

Get-ChildItem $root | Select-Object Name, Length
