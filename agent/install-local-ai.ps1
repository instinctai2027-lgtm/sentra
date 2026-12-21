# Installs the local AI runtime (Ollama + models + index) on a data drive.
# Nothing model-related is allowed to land on C:.
# Run elevated. Use -DryRun first.
#Requires -RunAsAdministrator
param(
  [string]$DataDrive = "D",                                  # default D:, verified not trusted
  [string]$Model = "qwen2.5:7b-instruct-q4_K_M",
  [string]$EmbedModel = "nomic-embed-text",
  [int]$RequiredFreeGB = 9,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function Say([string]$text) { Write-Host $text }
function Step([string]$label, [scriptblock]$action) {
  if ($DryRun) { Write-Host ("[dry-run] {0}" -f $label) -ForegroundColor Yellow; return }
  Write-Host ("==> {0}" -f $label) -ForegroundColor Cyan
  & $action
}

# ---- verify the data drive (default D:, never trusted blindly) --------------
function Show-Drives {
  Write-Host "Drives available on this PC:" -ForegroundColor Yellow
  Get-PSDrive -PSProvider FileSystem | ForEach-Object {
    $free = if ($_.Free -ne $null) { [math]::Round($_.Free / 1GB, 1) } else { "?" }
    Write-Host ("  {0}: {1} GB free" -f $_.Name, $free)
  }
}

$drive = $DataDrive.TrimEnd(":", "\")
if ($drive -match "^[cC]$") {
  Write-Host "Refusing to install on C: - the model store must live on another drive." -ForegroundColor Red
  Show-Drives
  Write-Host "Nothing was changed. Re-run with -DataDrive <letter>." -ForegroundColor Red
  exit 2
}
if (-not (Test-Path ($drive + ":\"))) {
  Write-Host ("Drive {0}: does not exist." -f $drive) -ForegroundColor Red
  Show-Drives
  Write-Host "Nothing was changed. Re-run with -DataDrive <letter>." -ForegroundColor Red
  exit 2
}
$drive = $drive + ":"
$probe = Join-Path $drive "StudyLockdownAI-write-test.tmp"
try {
  Set-Content -Path $probe -Value "write test" -ErrorAction Stop
  Remove-Item $probe -Force
} catch {
  Write-Host ("Drive {0} is not writable ({1})." -f $drive, $_.Exception.Message) -ForegroundColor Red
  Show-Drives
  Write-Host "Nothing was changed. Re-run with -DataDrive <letter>." -ForegroundColor Red
  exit 2
}
$root = "$drive\StudyLockdownAI"
$models = "$root\models"
$ollamaDir = "$root\ollama"
$tempDir = "$root\temp"
$downloads = "$root\downloads"

Say ""
Say "Study Lockdown - local AI setup"
Say ("  data drive : {0}" -f $root)
Say ("  chat model : {0} (~4.7 GB)" -f $Model)
Say ("  embeddings : {0} (~0.3 GB)" -f $EmbedModel)
Say ("  mode       : {0}" -f $(if ($DryRun) { "DRY RUN" } else { "APPLY" }))
Say ""

# ---- preflight -------------------------------------------------------------
if (-not (Test-Path "$drive\")) { throw "Drive $drive does not exist." }
$disk = Get-PSDrive -Name $drive.TrimEnd(":") -ErrorAction Stop
$freeGB = [math]::Round($disk.Free / 1GB, 1)
Say ("free space on {0}: {1} GB" -f $drive, $freeGB)
if ($freeGB -lt $RequiredFreeGB) {
  Write-Host ("Not enough space on {0}: {1} GB free, {2} GB needed (models + index + caches)." -f $drive, $freeGB, $RequiredFreeGB) -ForegroundColor Red
  Show-Drives
  Write-Host "Nothing was changed. Free up space, or re-run with -DataDrive <letter> pointing at a drive with enough room." -ForegroundColor Red
  exit 3
}

$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
Say ("RAM: {0} GB" -f $ramGB)
if ($ramGB -lt 12) {
  Write-Host "Warning: under 12 GB RAM. Use -Model qwen2.5:3b-instruct-q4_K_M for usable speed." -ForegroundColor Yellow
}
$gpu = Get-CimInstance Win32_VideoController | Where-Object { $_.AdapterRAM -gt 0 } | Select-Object -First 1
if ($gpu) { Say ("GPU: {0}" -f $gpu.Name) }

# ---- install ---------------------------------------------------------------
Step ("create {0}" -f $root) {
  New-Item -ItemType Directory -Force -Path $models, $ollamaDir, $tempDir, $downloads, "$root\logs" | Out-Null
}

Step "redirect model store, temp and download cache to the data drive" {
  [Environment]::SetEnvironmentVariable("OLLAMA_MODELS", $models, "Machine")
  $env:OLLAMA_MODELS = $models
  # This session (installer, ollama pull) must not write temp files to C: either.
  $env:TEMP = $tempDir
  $env:TMP = $tempDir
}

Step "install Ollama into the data drive" {
  if (Get-Command ollama -ErrorAction SilentlyContinue) {
    Say "    Ollama already installed; keeping the existing binary."
  } else {
    $installer = "$downloads\OllamaSetup.exe"
    Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $installer -UseBasicParsing
    Start-Process -FilePath $installer -ArgumentList "/VERYSILENT", "/DIR=`"$ollamaDir`"" -Wait
    Remove-Item $installer -Force -ErrorAction SilentlyContinue
  }
}

Step "run the Ollama server with HOME on the data drive (no profile writes on C:)" {
  $wrapper = "$root\ollama-serve.ps1"
  @"
`$env:OLLAMA_MODELS = '$models'
`$env:HOME = '$root'
`$env:USERPROFILE = '$root'
`$env:TEMP = '$tempDir'
`$env:TMP = '$tempDir'
& '$ollamaDir\ollama.exe' serve *>> '$root\logs\ollama.log'
"@ | Set-Content -Encoding UTF8 $wrapper
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$wrapper`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  Register-ScheduledTask -TaskName "StudyLockdownOllama" -Action $action -Trigger $trigger -Force | Out-Null
  Start-ScheduledTask -TaskName "StudyLockdownOllama"
  Start-Sleep -Seconds 6
}

Step "pull the models onto the data drive" {
  & "$ollamaDir\ollama.exe" pull $Model
  & "$ollamaDir\ollama.exe" pull $EmbedModel
}

Step "verify that no model data landed on C:" {
  & "$ollamaDir\ollama.exe" list
  $stray = @()
  foreach ($candidate in @("$env:USERPROFILE\.ollama\models", "C:\Users\$env:USERNAME\.ollama\models")) {
    if (Test-Path $candidate) {
      $size = (Get-ChildItem -Recurse -File $candidate -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
      if ($size -gt 50MB) { $stray += ("{0} = {1} GB" -f $candidate, [math]::Round($size / 1GB, 2)) }
    }
  }
  if ($stray.Count -gt 0) {
    Write-Host ("Warning: model files found on C:: {0}" -f ($stray -join "; ")) -ForegroundColor Red
    Write-Host "Remove that folder and re-run; OLLAMA_MODELS is set but a previous install left data behind." -ForegroundColor Red
  } else {
    Say "    clean: model data is on $models only"
  }
}

Say ""
if ($DryRun) { Say "[dry-run] nothing was changed." -ForegroundColor Green }
else { Say "Local AI ready on $root. The tutor listens on 127.0.0.1 only; nothing leaves this laptop." -ForegroundColor Green }
