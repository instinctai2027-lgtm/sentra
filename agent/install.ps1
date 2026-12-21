# Study Lockdown agent installer (Windows). Run in an elevated PowerShell.
# Use -DryRun first: it prints every change it would make and touches nothing.
#Requires -RunAsAdministrator
param(
  [Parameter(Mandatory = $true)][string]$ServerUrl,
  [string]$DeviceName = $env:COMPUTERNAME,
  [string]$InstallDir = "$env:ProgramData\StudyLockdown",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$ServiceName = "StudyLockdownAgent"
$AppDir = Join-Path $InstallDir "app"

function Step([string]$label, [scriptblock]$action) {
  if ($DryRun) {
    Write-Host ("[dry-run] {0}" -f $label) -ForegroundColor Yellow
    return
  }
  Write-Host ("==> {0}" -f $label) -ForegroundColor Cyan
  & $action
}

function Note([string]$text) { Write-Host ("    {0}" -f $text) -ForegroundColor DarkGray }

Write-Host ""
Write-Host "Study Lockdown installer" -ForegroundColor Green
Write-Host ("  server : {0}" -f $ServerUrl)
Write-Host ("  device : {0}" -f $DeviceName)
Write-Host ("  folder : {0}" -f $InstallDir)
Write-Host ("  mode   : {0}" -f $(if ($DryRun) { "DRY RUN (no changes)" } else { "APPLY" }))
Write-Host ""

Write-Host "Preflight" -ForegroundColor Cyan
$python = (Get-Command python -ErrorAction SilentlyContinue)
if (-not $python) { throw "Python 3.10+ is required (winget install Python.Python.3.12) and must be on PATH." }
$version = & $python.Source -c "import sys;print('.'.join(map(str,sys.version_info[:2])))"
Note ("python {0} at {1}" -f $version, $python.Source)
if ([version]$version -lt [version]"3.10") { throw "Python 3.10+ required, found $version" }

$edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
Note ("Windows edition: {0}" -f $edition)
if ($edition -match "Enterprise|Education") {
  Note "AppLocker is available on this edition (optional, not enabled by this installer)."
} else {
  Note "AppLocker is not available on this edition: enforcement uses the firewall, DNS, browser policies and the process guard."
}
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Note ("running elevated: {0}" -f $isAdmin)
Note ("existing service: {0}" -f [bool](Get-Service -Name $ServiceName -ErrorAction SilentlyContinue))
Note ("state folder exists: {0}" -f (Test-Path $InstallDir))

Step ("copy agent files to {0}" -f $AppDir) {
  New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
  Copy-Item -Recurse -Force "$PSScriptRoot\study_lockdown" (Join-Path $AppDir "study_lockdown")
}

$launcher = Join-Path $AppDir "study-lockdown.py"
Step ("write launcher {0}" -f $launcher) {
  @"
import sys
from study_lockdown.cli import main
sys.exit(main())
"@ | Set-Content -Encoding UTF8 $launcher
}

Step ("restrict ACL on {0} to SYSTEM + Administrators" -f $InstallDir) {
  icacls $InstallDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null
}

Step ("create service {0} (auto-start, restart on failure)" -f $ServiceName) {
  $binPath = "`"$($python.Source)`" `"$launcher`" sync"
  if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    sc.exe delete $ServiceName | Out-Null
    Start-Sleep -Seconds 2
  }
  sc.exe create $ServiceName binPath= $binPath start= auto obj= LocalSystem DisplayName= "Study Lockdown Agent" | Out-Null
  sc.exe description $ServiceName "Enforces study lockdown sessions on this device." | Out-Null
  sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null
}

$watchdog = Join-Path $AppDir "watchdog.ps1"
Step "install watchdog task (restarts the service every minute if stopped)" {
  @"
`$service = Get-Service -Name '$ServiceName' -ErrorAction SilentlyContinue
if (`$null -eq `$service) { exit 0 }
if (`$service.Status -ne 'Running') {
  Start-Service -Name '$ServiceName' -ErrorAction SilentlyContinue
  Add-Content -Path "$InstallDir\watchdog.log" -Value ("{0} restarted service (was {1})" -f (Get-Date -Format s), `$service.Status)
}
"@ | Set-Content -Encoding UTF8 $watchdog
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watchdog`""
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
  $principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
  Register-ScheduledTask -TaskName "StudyLockdownWatchdog" -Action $action -Trigger $trigger -Principal $principal -Force | Out-Null
}

if ($DryRun) {
  Write-Host ""
  Write-Host "[dry-run] would generate a recovery code (printed once) and start the service" -ForegroundColor Yellow
  Write-Host "[dry-run] nothing was changed." -ForegroundColor Green
  exit 0
}


# --- OCR for scanned uploads (free, no vision model) -------------------------
Step "install tesseract OCR with English and Arabic data" {
  $tesseract = (Get-Command tesseract -ErrorAction SilentlyContinue)
  if (-not $tesseract) {
    $tesseractExe = Join-Path $env:ProgramFiles "Tesseract-OCR\tesseract.exe"
    if (-not (Test-Path $tesseractExe)) {
      if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install --id UB-Mannheim.TesseractOCR -e --accept-package-agreements --accept-source-agreements --silent
      } else {
        Note "winget is not available; install Tesseract manually from https://github.com/UB-Mannheim/tesseract/wiki"
      }
    }
  }
  $tessdata = Join-Path $env:ProgramFiles "Tesseract-OCR\tessdata"
  if (Test-Path $tessdata) {
    foreach ($lang in @("ara", "eng")) {
      $target = Join-Path $tessdata "$lang.traineddata"
      if (-not (Test-Path $target)) {
        try {
          Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/tesseract-ocr/tessdata_fast/raw/main/$lang.traineddata" -OutFile $target
          Note ("installed {0} OCR data" -f $lang)
        } catch {
          Note ("could not download {0} OCR data: {1}" -f $lang, $_.Exception.Message)
        }
      }
    }
  } else {
    Note "tessdata folder not found; scanned uploads will be held for manual review instead of checked"
  }
}

Write-Host "==> generate the recovery code (shown once)" -ForegroundColor Cyan
$env:STUDY_LOCKDOWN_HOME = $InstallDir
& $python.Source $launcher recovery-code

Step "start the service" { Start-Service -Name $ServiceName; Start-Sleep -Seconds 3 }
Get-Service -Name $ServiceName | Format-Table Name, Status

Write-Host ""
Write-Host "Next steps" -ForegroundColor Green
Write-Host "  1. Save the recovery code printed above somewhere offline. It is shown once."
Write-Host "  2. Pair this device:"
Write-Host "     `"$($python.Source)`" `"$launcher`" pair --server $ServerUrl --code XXXX-XXXX --name `"$DeviceName`""
Write-Host "  3. From the dashboard start a 5-minute session, then run:"
Write-Host "     `"$($python.Source)`" `"$launcher`" verify"
Write-Host "  4. Test the emergency exit while the session runs:"
Write-Host "     `"$($python.Source)`" `"$launcher`" emergency --reason laptop_troubleshooting --note `"installer check`""
