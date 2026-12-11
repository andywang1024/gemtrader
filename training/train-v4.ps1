# Phase 4: keep training the current game AI (the v2x champion bundled in the engine) on the
# corrected card list. All earlier self-play data used the old, wrong cards and was deleted, so
# iteration 0 self-plays with the champion itself and trains from its weights. Uses every CPU
# thread (add --workers N to leave some free) and never rebuilds the game's engine, so a running
# game is not reloaded; bundle a new champion by hand afterwards with export_weights.py.
Set-Location $PSScriptRoot
$env:PYTHONIOENCODING = "utf-8"
Start-Process powershell -WindowStyle Hidden -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "$PSScriptRoot\keep-awake.ps1"
& "$PSScriptRoot\.venv\Scripts\python.exe" loop.py --run runs/v4 --seed-run runs/v2x --seed-init `
	--hidden 512,512,256 --full-sims 300 --league-prob 0.3 --no-bundle --iters 12 `
	--report "学习日志-第四阶段.md"
