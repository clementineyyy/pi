using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Text;
using System.Threading;

internal sealed class PiPersonalAgentCompanionService : ServiceBase
{
	private readonly object gate = new object();
	private Timer restartTimer;
	private Process child;
	private string logPath;
	private bool stopping;
	private bool startupSmokeCheckAttempted;
	private bool startupSmokeCheckPassed;

	public PiPersonalAgentCompanionService()
	{
		ServiceName = "PiPersonalAgentCompanion";
		CanStop = true;
		CanShutdown = true;
		AutoLog = true;
	}

	protected override void OnStart(string[] args)
	{
		restartTimer = new Timer(_ => StartChildIfStopped(), null, 0, 5000);
	}

	protected override void OnStop()
	{
		stopping = true;
		if (restartTimer != null) restartTimer.Dispose();
		lock (gate)
		{
			if (child != null && !child.HasExited)
			{
				try { child.Kill(); child.WaitForExit(5000); }
				catch (Exception error) { Log(error.ToString()); }
			}
			if (child != null) child.Dispose();
			child = null;
		}
	}

	protected override void OnShutdown()
	{
		OnStop();
		base.OnShutdown();
	}

	private void StartChildIfStopped()
	{
		lock (gate)
		{
			if (stopping || (startupSmokeCheckAttempted && !startupSmokeCheckPassed) || (child != null && !child.HasExited)) return;
			if (child != null) child.Dispose();
			try
			{
				Dictionary<string, string> config = ReadConfig(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "pi-personal-agent", "companion.config"));
				logPath = config["logPath"];
				string smokeId = config["smokeId"];
				startupSmokeCheckAttempted = true;
				if (!RunPowerShellSmokeCheck(config["powerShellPath"]))
				{
					Log("SERVICE_CONTEXT_SMOKE " + smokeId + " FAIL");
					return;
				}
				startupSmokeCheckPassed = true;
				Log("SERVICE_CONTEXT_SMOKE " + smokeId + " PASS");
				ProcessStartInfo start = new ProcessStartInfo();
				start.FileName = config["nodePath"];
				start.Arguments = "--experimental-strip-types " + Quote(config["entryPath"]);
				start.WorkingDirectory = Path.GetDirectoryName(config["entryPath"]);
				start.UseShellExecute = false;
				start.CreateNoWindow = true;
				start.RedirectStandardOutput = true;
				start.RedirectStandardError = true;
				start.EnvironmentVariables["AGENT_PC_COMPANION_URL"] = config["cloudUrl"];
				start.EnvironmentVariables["AGENT_PC_COMPANION_TOKEN"] = config["token"];
				start.EnvironmentVariables["AGENT_PC_COMPANION_STATE"] = config["statePath"];
				start.EnvironmentVariables["AGENT_PC_COMPANION_POWERSHELL_PATH"] = config["powerShellPath"];
				Process next = new Process();
				next.StartInfo = start;
				next.EnableRaisingEvents = true;
				next.OutputDataReceived += (_, eventArgs) => { if (eventArgs.Data != null) Log(eventArgs.Data); };
				next.ErrorDataReceived += (_, eventArgs) => { if (eventArgs.Data != null) Log(eventArgs.Data); };
				next.Exited += (_, __) => { lock (gate) { if (child == next) child = null; } };
				if (!next.Start()) throw new InvalidOperationException("Node companion process did not start.");
				child = next;
				next.BeginOutputReadLine();
				next.BeginErrorReadLine();
			}
			catch (Exception error)
			{
				Log(error.ToString());
			}
		}
	}

	private bool RunPowerShellSmokeCheck(string powerShellPath)
	{
		Process smoke = null;
		try
		{
			ProcessStartInfo start = new ProcessStartInfo();
			start.FileName = powerShellPath;
			start.Arguments = "-NoLogo -NoProfile -NonInteractive -Command " + Quote("try { Get-Location | Out-Null; exit 0 } catch { exit 1 }");
			start.UseShellExecute = false;
			start.CreateNoWindow = true;
			smoke = Process.Start(start);
			if (smoke == null) return false;
			if (!smoke.WaitForExit(20000))
			{
				try { smoke.Kill(); smoke.WaitForExit(5000); }
				catch { }
				return false;
			}
			return smoke.ExitCode == 0;
		}
		catch (Exception error)
		{
			Log("PowerShell service-context smoke check error: " + error.GetType().Name + ": " + error.Message);
			return false;
		}
		finally
		{
			if (smoke != null) smoke.Dispose();
		}
	}

	private void Log(string message)
	{
		try { File.AppendAllText(logPath ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "pi-personal-agent", "companion.log"), DateTime.UtcNow.ToString("o") + " " + message + Environment.NewLine); }
		catch { }
	}

	private static Dictionary<string, string> ReadConfig(string path)
	{
		Dictionary<string, string> values = new Dictionary<string, string>(StringComparer.Ordinal);
		foreach (string line in File.ReadAllLines(path, Encoding.UTF8))
		{
			int separator = line.IndexOf('=');
			if (separator <= 0) continue;
			string key = line.Substring(0, separator);
			string encoded = line.Substring(separator + 1);
			values[key] = Encoding.UTF8.GetString(Convert.FromBase64String(encoded));
		}
		return values;
	}

	private static string Quote(string value)
	{
		StringBuilder quoted = new StringBuilder("\"");
		int backslashes = 0;
		foreach (char character in value)
		{
			if (character == '\\') { backslashes++; continue; }
			if (character == '"') quoted.Append('\\', backslashes * 2 + 1);
			else quoted.Append('\\', backslashes);
			quoted.Append(character);
			backslashes = 0;
		}
		quoted.Append('\\', backslashes * 2);
		quoted.Append('"');
		return quoted.ToString();
	}

	private static void Main()
	{
		ServiceBase.Run(new PiPersonalAgentCompanionService());
	}
}
