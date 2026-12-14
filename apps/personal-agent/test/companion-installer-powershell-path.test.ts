// Windows PowerShell 7 executable selection for the PC companion service.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("companion installer finds Store PowerShell package executables and skips execution aliases", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-companion-powershell-selection-"));
	t.after(async () => { await rm(directory, { recursive: true, force: true }); });

	const helperPath = fileURLToPath(new URL("../companion/Select-PowerShellPath.ps1", import.meta.url));
	const installerSource = await readFile(new URL("../companion/Install-CompanionService.ps1", import.meta.url), "utf8");
	assert.match(installerSource, /\.\s+\(Join-Path \$PSScriptRoot "Select-PowerShellPath\.ps1"\)/u);
	assert.match(installerSource, /Get-AppxPackage\s+-Name "Microsoft\.PowerShell"/u);
	assert.match(installerSource, /\$powerShellCandidates\s+\+=\s+Join-Path \$packagedPowerShell\.InstallLocation "pwsh\.exe"/u);
	assert.match(installerSource, /Select-CompanionPowerShellPath\s+-Candidates\s+\$powerShellCandidates/u);
	const packageExecutable = join(directory, "WindowsApps", "Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe", "pwsh.exe");
	const aliasExecutable = join(directory, "Microsoft", "WindowsApps", "pwsh.exe");
	const classicExecutable = join(directory, "PowerShell", "7", "pwsh.exe");
	await mkdir(join(directory, "WindowsApps", "Microsoft.PowerShell_7.7.0.0_x64__8wekyb3d8bbwe"), { recursive: true });
	await mkdir(join(directory, "Microsoft", "WindowsApps"), { recursive: true });
	await mkdir(join(directory, "PowerShell", "7"), { recursive: true });
	await writeFile(packageExecutable, "store package fixture");
	await writeFile(aliasExecutable, "execution alias fixture");
	await writeFile(classicExecutable, "classic executable fixture");

	const quote = (value: string): string => `'${value.replaceAll("'", "''")}'`;
	const script = [
		`. ${quote(helperPath)}`,
		`$packageExecutable = ${quote(packageExecutable)}`,
		`$aliasExecutable = ${quote(aliasExecutable)}`,
		`$classicExecutable = ${quote(classicExecutable)}`,
		"$selected = Select-CompanionPowerShellPath -Candidates @($packageExecutable, $classicExecutable)",
		"if ($selected -ne $packageExecutable) { throw \"Expected Store package path, got '$selected'.\" }",
		"$storeOnly = $null",
		"try { $storeOnly = Select-CompanionPowerShellPath -Candidates @($aliasExecutable) } catch { }",
		"if ($storeOnly) { throw \"WindowsApps execution alias must not be selected as a service executable.\" }",
		"Write-Output 'PASS'",
	].join("\n");
	const output = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" }).trim();
	assert.equal(output, "PASS");
});
