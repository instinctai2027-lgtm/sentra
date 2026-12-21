# Installs the local AI runtime (Ollama + models) on a data drive, never on C:.
# Run elevated. Use -DryRun first.
#Requires -RunAsAdministrator
param(
  [Parameter(Mandatory = $true)][string]$DataDrive,          # e.g. D
  [string]$Model = "qwen2.5:7b-instruct-q4_K_M",
  [string]$EmbedModel = "nomic-embed-text",
  [int]$RequiredFreeGB = 9,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$drive = $DataDrive.TrimEnd(":", "\") + ":"
$root = "$drive\StudyLockdownAI"
$models = "$root\models"
$ollamaDir = "$root\ollama"

function Say([string]$text) { Write-Host $text }
function Step([string]$label, [scriptblock]$action) {
  if ($DryRun) { Write-Host ("[dry-run] {0}" -f $label) -ForegroundColor Yellow; return }
  Write-Host ("==> {0}" -f $label) -ForegroundColor Cyan
  & $action
}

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
  Write-Host ("Not enough space on {0}: {1} GB free, {2} GB needed (models + embeddings index + logs)." -f $drive, $freeGB, $RequiredFreeGB) -ForegroundColor Red
  Write-Host "Nothing was changed. Free up space or pass -DataDrive with a larger drive." -ForegroundColor Red
  exit 3
}

$ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
Say ("RAM: {0} GB" -f $ramGB)
if ($ramGB -lt 12) {
  Write-Host "Warning: under 12 GB RAM. A 7B model may swap badly; use -Model qwen2.5:3b-instruct-q4_K_M instead." -ForegroundColor Yellow
}
$gpu = Get-CimInstance Win32_VideoController | Where-Object { $_.AdapterRAM -gt 0 } | Select-Object -First 1
if ($gpu) { Say ("GPU: {0}" -f $gpu.Name) }

# ---- install ---------------------------------------------------------------
Step ("create {0}" -f $root) { New-Item -ItemType Directory -Force -Path $models, $ollamaDir | Out-Null }

Step "point Ollama's model store at the data drive (machine-wide)" {
  [Environment]::SetEnvironmentVariable("OLLAMA_MODELS", $models, "Machine")
  $env:OLLAMA_MODELS = $models
}

Step "install Ollama into the data drive" {
  if (Get-Command ollama -ErrorAction SilentlyContinue) {
    Say "    Ollama already installed; keeping the existing binary."
  } else {
    $installer = "$root\OllamaSetup.exe"
    Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $installer -UseBasicParsing
    Start-Process -FilePath $installer -ArgumentList "/VERYSILENT", "/DIR=`"$ollamaDir`"" -Wait
  }
}

Step "start Ollama and pull the models onto the data drive" {
  if (-not (Get-Process ollama -ErrorAction SilentlyContinue)) { Start-Process "ollama" -ArgumentList "serve" -WindowStyle Hidden }
  Start-Sleep -Seconds 4
  & ollama pull $Model
  & ollama pull $EmbedModel
}

Step "verify" {
  & ollama list
  Say ("model store: {0}" -f $models)
}

Say ""
if ($DryRun) { Say "[dry-run] nothing was changed." -ForegroundColor Green }
else { Say "Local AI ready. The tutor runs on 127.0.0.1 only; nothing leaves this laptop." -ForegroundColor Green }
