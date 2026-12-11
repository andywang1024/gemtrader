# Starts the GPU training run (run2.py) as a detached process through WMI, so it keeps running
# when the terminal or the Claude session that started it closes. Resumable: run it again with
# the same -Run to continue. Stop with stop2.ps1 (asks the run to finish its current step).
param(
	[Parameter(Mandatory)][string]$Run,
	[double]$Hours = 72,
	[string]$Extra = "",
	# Python with torch + numpy: $env:GEMTRADER_PY if set, else training/.venv.
	[string]$Python = $(if ($env:GEMTRADER_PY) { $env:GEMTRADER_PY } else { Join-Path $PSScriptRoot ".venv\Scripts\python.exe" })
)
$py = $Python
$script = Join-Path $PSScriptRoot "run2.py"
New-Item -ItemType Directory -Force $Run | Out-Null
$cmd = "`"$py`" -u `"$script`" --run `"$Run`" --hours $Hours $Extra"
$cmd | Out-File -Encoding utf8 (Join-Path $Run "command.txt")
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
	CommandLine      = $cmd
	CurrentDirectory = $PSScriptRoot
}
"started: return $($r.ReturnValue), pid $($r.ProcessId)"
