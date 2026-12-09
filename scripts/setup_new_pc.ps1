# One-click setup of the trading app on a new Windows PC (2026-12-08, his "All changes push it to GitHub so my app
# will work on any windows machine"). Run "Setup on a new PC.bat" from the downloaded folder. It:
#   1. checks Python 3.12 and Node 20+ are installed (and says where to get them if not),
#   2. makes the Python environment (.venv) and installs requirements.txt,
#   3. installs the frontend's packages exactly as locked (pnpm-lock.yaml),
#   4. makes .env from .env.example if there is none (your keys go in by hand - never through GitHub),
#   5. builds the frontend.
# Safe to run again: each step skips what is already done. -CheckOnly only reports what is missing.

param([switch]$CheckOnly)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$venvPython = Join-Path $repoRoot ".venv\Scripts\python.exe"
$frontend = Join-Path $repoRoot "frontend"
$PNPM = "pnpm@11.11.0"   # the version this PC installed node_modules with

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Done($text) { Write-Host "   OK  $text" -ForegroundColor Green }
function Missing($text) { Write-Host "   MISSING  $text" -ForegroundColor Yellow }

function Find-Python {
    # The app is built and tested on Python 3.12.
    # APP_PYTHON (a full path to a python.exe 3.12) wins when set.
    $tries = @()
    if ($env:APP_PYTHON) { $tries += ,@($env:APP_PYTHON) }
    $tries += ,@("py", "-3.12"); $tries += ,@("python3.12"); $tries += ,@("python")
    foreach ($try in $tries) {
        $exe = $try[0]
        if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
        $probe = @($try | Select-Object -Skip 1) + @("-c", "import sys; print('%d.%d' % sys.version_info[:2])")
        # Windows' "Python was not found" store stub writes to stderr and fails: skip it, never stop on it.
        $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
        try { $ver = & $exe @probe 2>$null; $code = $LASTEXITCODE } catch { $ver = ""; $code = 1 }
        finally { $ErrorActionPreference = $old }
        if ($code -eq 0 -and "$ver".Trim() -eq "3.12") { return ,$try }
    }
    return $null
}

function Get-NodeMajor {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return 0 }
    $v = (& node --version) -replace "^v", ""
    return [int]($v.Split(".")[0])
}

# --- 1. prerequisites ---------------------------------------------------------------------------------------
Step "Checking Python 3.12 and Node 20+"
$py = Find-Python
$nodeMajor = Get-NodeMajor
$ok = $true
if ($py) { Done "Python 3.12 ($($py -join ' '))" } else {
    Missing "Python 3.12 - install it from https://www.python.org/downloads/ (tick 'Add python.exe to PATH'), or run: winget install Python.Python.3.12"
    $ok = $false
}
if ($nodeMajor -ge 20) { Done "Node $nodeMajor" } else {
    Missing "Node 20 or newer - install the LTS from https://nodejs.org/, or run: winget install OpenJS.NodeJS.LTS"
    $ok = $false
}
$envFile = Join-Path $repoRoot ".env"
if (Test-Path -LiteralPath $envFile) { Done ".env is there" } else { Missing ".env (made from .env.example in step 4)" }
if (Test-Path -LiteralPath $venvPython) { Done "Python environment (.venv)" } else { Missing "Python environment (.venv) (step 2)" }
if (Test-Path -LiteralPath (Join-Path $frontend "node_modules")) { Done "frontend packages" } else { Missing "frontend packages (step 3)" }
if ($CheckOnly) { if ($ok) { exit 0 } else { exit 2 } }
if (-not $ok) {
    Write-Host ""
    Write-Host "Install what is missing above, close this window, and run 'Setup on a new PC.bat' again." -ForegroundColor Yellow
    exit 2
}

# --- 2. Python environment ----------------------------------------------------------------------------------
Step "Python environment"
if (-not (Test-Path -LiteralPath $venvPython)) {
    $exe = $py[0]; $pre = @($py | Select-Object -Skip 1)
    & $exe @pre -m venv (Join-Path $repoRoot ".venv")
    if ($LASTEXITCODE -ne 0) { throw "Could not make the Python environment." }
}
# pip and pnpm print progress on stderr; Windows PowerShell must not treat that as a failure - the exit codes decide.
$ErrorActionPreference = "Continue"
& $venvPython -m pip install --upgrade pip --quiet
# The exact, proven package set of the running app (requirements-lock.txt), as is: --no-deps keeps pip from
# re-solving it into versions the app was never run with. Without the lock, the short list.
$lock = Join-Path $repoRoot "requirements-lock.txt"
if (Test-Path -LiteralPath $lock) { & $venvPython -m pip install --no-deps -r $lock }
else { & $venvPython -m pip install -r (Join-Path $repoRoot "requirements.txt") }
if ($LASTEXITCODE -ne 0) { throw "Installing the Python packages failed." }
Done "Python packages installed"

# --- 3. frontend packages -----------------------------------------------------------------------------------
Step "Frontend packages"
Push-Location $frontend
try {
    & npx --yes $PNPM install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw "Installing the frontend packages failed." }
}
finally { Pop-Location }
Done "frontend packages installed"

# --- 4. .env ------------------------------------------------------------------------------------------------
Step "Settings file (.env)"
if (-not (Test-Path -LiteralPath $envFile)) {
    Copy-Item -LiteralPath (Join-Path $repoRoot ".env.example") -Destination $envFile
    Done ".env made from .env.example - put your keys in it (see docs\NEW_WINDOWS_PC.md)"
} else { Done ".env kept as it is" }

# --- 5. build -----------------------------------------------------------------------------------------------
Step "Building the app"
Push-Location $frontend
try {
    & npx --yes $PNPM run build
    if ($LASTEXITCODE -ne 0) { throw "The frontend build failed." }
}
finally { Pop-Location }
Done "built"

Write-Host ""
Write-Host "Setup finished." -ForegroundColor Green
Write-Host "Next: 1) put your keys in .env   2) sign in to Schwab once (docs\SETUP.md)   3) double-click 'Start Trading App.bat'"
