$ErrorActionPreference = 'Stop'
$target = Join-Path $HOME '.chives'
if (Test-Path -LiteralPath $target) { throw "Existing $target. See INSTALL.md before upgrading." }
git clone --branch main --single-branch https://github.com/xionglaoshi/chives.git $target
if ($LASTEXITCODE -ne 0) { throw "Git clone failed" }
Push-Location $target
try {
    py -3.12 install.py
    if ($LASTEXITCODE -ne 0) { throw "Installation failed" }
} finally { Pop-Location }
