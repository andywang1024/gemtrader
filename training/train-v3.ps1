# Phase 3: teach the bots the official gem-return rule (710 features / 96 actions).
# Continues from the v2 champion grown with expand_weights.py, on v2 data re-encoded with
# convert_data.py (both in runs/v2x). Uses every CPU thread (add --workers N to leave some free)
# and never rebuilds the game's engine, so a running game is not reloaded; bundle a new champion
# by hand afterwards.
Set-Location $PSScriptRoot
$env:PYTHONIOENCODING = "utf-8"
Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "$PSScriptRoot\keep-awake.ps1"
& "$PSScriptRoot\.venv\Scripts\python.exe" loop.py --run runs/v3 --seed-run runs/v2x --seed-init --seed-epochs 2 `
	--hidden 512,512,256 --full-sims 300 --league-prob 0.3 --no-bundle --iters 12 `
	--report "学习日志-第三阶段.md"
