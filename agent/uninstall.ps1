#Removes the Study Lockdown agent. Run elevated. Never touches Windows security settings.
#Requires -RunAsAdministrator
$ErrorActionPreference = "Stop"
$ServiceName = "StudyLockdownAgent"
$InstallDir = "$env:ProgramData\StudyLockdown"

Write-Host "Stopping and removing the service"
Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
sc.exe delete $ServiceName | Out-Null
Unregister-ScheduledTask -TaskName "StudyLockdownWatchdog" -Confirm:$false -ErrorAction SilentlyContinue

Write-Host "Removing our firewall rules and restoring the outbound policy"
netsh advfirewall firewall delete rule name="SL-*" | Out-Null
netsh advfirewall set allprofiles firewallpolicy blockinbound,allowoutbound | Out-Null
netsh advfirewall set allprofiles state on | Out-Null

Write-Host "Removing browser policies written by the agent"
foreach ($root in @("SOFTWARE\Policies\Google\Chrome","SOFTWARE\Policies\Microsoft\Edge","SOFTWARE\Policies\BraveSoftware\Brave")) {
  foreach ($key in @("DnsOverHttpsMode","QuicAllowed","IncognitoModeAvailability","BrowserSignin","BuiltInDnsClientEnabled")) {
    reg delete "HKLM\$root" /v $key /f 2>$null | Out-Null
  }
  reg delete "HKLM\$root\URLBlocklist" /f 2>$null | Out-Null
  reg delete "HKLM\$root\URLAllowlist" /f 2>$null | Out-Null
}

Write-Host "Keeping state in $InstallDir (session history). Delete it manually for a clean slate."
