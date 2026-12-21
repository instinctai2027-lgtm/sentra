# Study Lockdown agent installer (Windows). Run in an elevated PowerShell.
#Requires -RunAsAdministrator
param(
  [Parameter(Mandatory = $true)][string]$ServerUrl,
  [string]$DeviceName = $env:COMPUTERNAME,
  [string]$InstallDir = "$env:ProgramData\StudyLockdown"
)

$ErrorActionPreference = "Stop"
$ServiceName = "StudyLockdownAgent"
$AppDir = Join-Path $InstallDir "app"

function Write-Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }

Write-Step "Checking prerequisites"
$python = (Get-Command python -ErrorAction SilentlyContinue)
if (-not $python) { throw "Python 3.10+ is required (winget install Python.Python.3.12) and must be on PATH." }
$version = & $python.Source -c "import sys;print('.'.join(map(str,sys.version_info[:2])))"
if ([version]$version -lt [version]"3.10") { throw "Python 3.10+ required, found $version" }

$edition = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID
Write-Host "Windows edition: $edition"
$appLocker = ($edition -match "Enterprise|Education")
Write-Host ("AppLocker enforcement available: {0} (only needed for the optional app-policy layer)" -f $appLocker)

Write-Step "Copying agent to $AppDir"
New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
Copy-Item -Recurse -Force "$PSScriptRoot\study_lockdown" (Join-Path $AppDir "study_lockdown")
$launcher = Join-Path $AppDir "study-lockdown.py"
@"
import sys
from study_lockdown.cli import main
sys.exit(main())
"@ | Set-Content -Encoding UTF8 $launcher

Write-Step "Locking down the state directory ACL"
icacls $InstallDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null

Write-Step "Creating the Windows service (auto-start, restart on failure)"
$binPath = "`"$($python.Source)`" `"$launcher`" sync"
if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) {
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  sc.exe delete $ServiceName | Out-Null
  Start-Sleep -Seconds 2
}
sc.exe create $ServiceName binPath= $binPath start= auto obj= LocalSystem DisplayName= "Study Lockdown Agent" | Out-Null
sc.exe description $ServiceName "Enforces study lockdown sessions on this device." | Out-Null
sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null

Write-Step "Installing the watchdog scheduled task (restarts the service every minute if stopped)"
$watchdog = Join-Path $AppDir "watchdog.ps1"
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

Write-Step "Generating the recovery code (shown once)"
$env:STUDY_LOCKDOWN_HOME = $InstallDir
& $python.Source $launcher recovery-code

Write-Step "Starting the service"
Start-Service -Name $ServiceName
Start-Sleep -Seconds 3
Get-Service -Name $ServiceName | Format-Table Name, Status

Write-Host ""
Write-Host "Next steps:" -ForegroundColor Green
Write-Host "  1. Save the recovery code printed above somewhere offline (phone, paper). It is shown once."
Write-Host "  2. Pair this device:"
Write-Host "     `"$($python.Source)`" `"$launcher`" pair --server $ServerUrl --code XXXX-XXXX --name `"$DeviceName`""
Write-Host "  3. Verify enforcement from the dashboard, then run:"
Write-Host "     `"$($python.Source)`" `"$launcher`" verify"
