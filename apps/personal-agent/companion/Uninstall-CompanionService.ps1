$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
	throw "Run this uninstaller from an elevated administrator PowerShell window."
}
$service = Get-Service -Name "PiPersonalAgentCompanion" -ErrorAction SilentlyContinue
if (-not $service) { return }
if ($service.Status -ne "Stopped") { Stop-Service -Name $service.Name -Force }
sc.exe delete "PiPersonalAgentCompanion" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Windows could not remove the companion service." }
Write-Output "Removed the companion service. The local command journal and configuration were kept under ProgramData."
