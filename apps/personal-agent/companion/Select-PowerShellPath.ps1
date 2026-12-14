# Selects a stable PowerShell executable path for the Windows companion service.

function Select-CompanionPowerShellPath {
	[CmdletBinding()]
	param(
		[Parameter(Mandatory = $true)]
		[string[]]$Candidates
	)

	foreach ($candidate in $Candidates) {
		if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
		if ($candidate -match '(?i)[\\/]Microsoft[\\/]WindowsApps[\\/]') { continue }
		if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
	}
	return $null
}
