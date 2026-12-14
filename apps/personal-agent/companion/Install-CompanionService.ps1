param(
	[Parameter(Mandatory = $true)]
	[uri]$CloudUrl
)

$ErrorActionPreference = "Stop"

if ($PSVersionTable.PSEdition -ne "Desktop" -or $PSVersionTable.PSVersion.Major -ne 5) {
	throw "Run this installer with Windows PowerShell 5.1 (powershell.exe)."
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
	throw "Run this installer from an elevated administrator PowerShell window."
}
if ($CloudUrl.Scheme -ne "https" -and -not $CloudUrl.IsLoopback) {
	throw "CloudUrl must use HTTPS outside localhost."
}
if (Get-Service -Name "PiPersonalAgentCompanion" -ErrorAction SilentlyContinue) {
	throw "PiPersonalAgentCompanion is already installed. Uninstall it before replacing the service."
}

$node = Get-Command "node.exe" -CommandType Application -ErrorAction Stop
$nodeVersionText = (& $node.Source --version).Trim().TrimStart("v")
$nodeVersion = [version]$nodeVersionText
if ($nodeVersion -lt [version]"22.19") { throw "Node.js 22.19 or newer is required; found $nodeVersionText." }
. (Join-Path $PSScriptRoot "Select-PowerShellPath.ps1")
$powerShellCandidates = @(
	(Join-Path $env:ProgramFiles "PowerShell\7\pwsh.exe"),
	(Join-Path $env:LOCALAPPDATA "Programs\PowerShell\7\pwsh.exe")
)
$packagedPowerShell = Get-AppxPackage -Name "Microsoft.PowerShell" -ErrorAction SilentlyContinue |
	Sort-Object { [version]$_.Version } -Descending |
	Select-Object -First 1
if ($packagedPowerShell) {
	$powerShellCandidates += Join-Path $packagedPowerShell.InstallLocation "pwsh.exe"
}
$powerShellCandidates += @(
	Get-Command "pwsh.exe" -CommandType Application -All -ErrorAction SilentlyContinue |
		Where-Object { $_.Source -and $_.Source -notmatch '(?i)\\WindowsApps\\' } |
		ForEach-Object Source
)
$powerShellPath = Select-CompanionPowerShellPath -Candidates $powerShellCandidates
if (-not $powerShellPath) {
	throw "PowerShell 7 is installed but its executable could not be found. Installations from the MSI, ZIP, or Microsoft Store package are supported."
}
$powerShellVersionText = (& $powerShellPath -NoLogo -NoProfile -Command '$PSVersionTable.PSVersion.ToString()').Trim()
$powerShellVersion = [version]$powerShellVersionText
if ($powerShellVersion.Major -lt 7) { throw "PowerShell 7 or newer is required; found $powerShellVersionText." }
$tokenSecure = Read-Host "Cloud companion bearer token" -AsSecureString
$tokenPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure)
try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPointer) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPointer) }
if ($token.Length -lt 32) { throw "Use a companion token with at least 32 characters." }
$healthUri = [uri]::new($CloudUrl, "/api/companion/health")
$healthRequest = [Net.HttpWebRequest]::Create($healthUri)
$healthRequest.Method = "GET"
$healthRequest.Headers[[Net.HttpRequestHeader]::Authorization] = "Bearer $token"
$healthRequest.Timeout = 10000
$healthRequest.ReadWriteTimeout = 10000
try {
	$healthResponse = [Net.HttpWebResponse]$healthRequest.GetResponse()
	try {
		if ([int]$healthResponse.StatusCode -ne 204) {
			throw "Companion authentication preflight failed (HTTP $([int]$healthResponse.StatusCode)). Check the CloudUrl and token configuration."
		}
	} finally { $healthResponse.Close() }
} catch [Net.WebException] {
	$statusCode = 0
	if ($_.Exception.Response -is [Net.HttpWebResponse]) {
		$statusCode = [int]$_.Exception.Response.StatusCode
		$_.Exception.Response.Close()
	}
	if ($statusCode -eq 401 -or $statusCode -eq 403) {
		throw "Companion authentication preflight was rejected (HTTP $statusCode). Verify that this token matches the cloud companion configuration."
	}
	if ($statusCode -ne 0) {
		throw "Companion authentication preflight failed (HTTP $statusCode). Verify the CloudUrl and cloud service availability."
	}
	throw "Could not reach the companion authentication preflight endpoint. Verify the CloudUrl, network connection, and cloud service availability."
}
$credential = Get-Credential -UserName $identity.Name -Message "Enter the owner's administrator account for the boot service."
if ($credential.UserName -ne $identity.Name) { throw "The service must run as the administrator account that launched this installer." }

$installDirectory = Join-Path $env:ProgramData "pi-personal-agent"
$appDirectory = Join-Path $installDirectory "app"
$stateDirectory = Join-Path $installDirectory "state"
New-Item -ItemType Directory -Path $appDirectory, $stateDirectory -Force | Out-Null
$serviceUser = $credential.UserName
$serviceUserSid = ([Security.Principal.NTAccount]::new($serviceUser)).Translate([Security.Principal.SecurityIdentifier]).Value
$installAcl = @(
	"*S-1-5-18:(OI)(CI)F",
	"*S-1-5-32-544:(OI)(CI)F",
	"*$($serviceUserSid):(OI)(CI)F"
)
& icacls.exe $installDirectory /inheritance:r /grant:r $installAcl /C | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not set the companion installation directory ACL." }
& icacls.exe (Join-Path $installDirectory "*") /reset /T /C | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Could not reset permissions on existing companion files." }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "..\src\companion\main.ts") -Destination $appDirectory -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "..\src\companion\processes.ts") -Destination $appDirectory -Force
$serviceSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot "..\src\companion\windows-service.cs") -Raw
$serviceExecutable = Join-Path $installDirectory "PiPersonalAgentCompanionService.exe"
Add-Type -Language CSharp -TypeDefinition $serviceSource -ReferencedAssemblies "System.ServiceProcess.dll" -OutputType ConsoleApplication -OutputAssembly $serviceExecutable

function Encode-ConfigValue([string]$value) {
	return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value))
}
$smokeId = [guid]::NewGuid().ToString("N")
$config = @(
	"nodePath=$(Encode-ConfigValue $node.Source)",
	"entryPath=$(Encode-ConfigValue (Join-Path $appDirectory "main.ts"))",
	"cloudUrl=$(Encode-ConfigValue $CloudUrl.AbsoluteUri)",
	"powerShellPath=$(Encode-ConfigValue $powerShellPath)",
	"token=$(Encode-ConfigValue $token)",
	"statePath=$(Encode-ConfigValue $stateDirectory)",
	"logPath=$(Encode-ConfigValue (Join-Path $installDirectory "companion.log"))",
	"smokeId=$(Encode-ConfigValue $smokeId)"
) -join "`n"
$configPath = Join-Path $installDirectory "companion.config"
[IO.File]::WriteAllText($configPath, $config, [Text.UTF8Encoding]::new($false))
New-Service -Name "PiPersonalAgentCompanion" -DisplayName "pi Personal Agent PC Companion" -Description "Runs cloud-authorized PowerShell commands for the owner." -BinaryPathName "`"$serviceExecutable`"" -Credential $credential -StartupType Automatic | Out-Null
try {
	Start-Service -Name "PiPersonalAgentCompanion"
	$logPath = Join-Path $installDirectory "companion.log"
	$passMarker = "SERVICE_CONTEXT_SMOKE $smokeId PASS"
	$failMarker = "SERVICE_CONTEXT_SMOKE $smokeId FAIL"
	$deadline = [DateTime]::UtcNow.AddSeconds(45)
	$smokeResult = $null
	do {
		if (Test-Path -LiteralPath $logPath) {
			$logContent = [IO.File]::ReadAllText($logPath)
			if ($logContent.Contains($passMarker)) { $smokeResult = "PASS"; break }
			if ($logContent.Contains($failMarker)) { $smokeResult = "FAIL"; break }
		}
		Start-Sleep -Milliseconds 500
	} while ([DateTime]::UtcNow -lt $deadline)
	if ($smokeResult -ne "PASS") {
		throw $(if ($smokeResult -eq "FAIL") { "The service-context PowerShell smoke check failed; inspect companion.log for details." } else { "Timed out waiting for the service-context PowerShell smoke check; inspect companion.log and verify the service account can launch PowerShell 7." })
	}
} catch {
	$startError = $_.Exception.Message
	Stop-Service -Name "PiPersonalAgentCompanion" -Force -ErrorAction SilentlyContinue
	& sc.exe delete "PiPersonalAgentCompanion" | Out-Null
	throw "Companion service installation failed: $startError The newly created service was stopped and removed."
}
Write-Output "Installed and started PiPersonalAgentCompanion as $serviceUser. It starts automatically before interactive sign-in."
