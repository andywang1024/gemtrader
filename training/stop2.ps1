# Asks a run started by start2.ps1 to stop: trainer and self-play finish their current step and
# exit, then run2.py exits. Takes up to a minute or two.
param([Parameter(Mandatory)][string]$Run)
"stop requested" | Out-File -Encoding utf8 (Join-Path $Run "STOP")
"STOP written to $Run; check $Run\run.log for 'all stopped'"
