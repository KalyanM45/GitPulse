# Build and deploy the GitPulse backend to AWS Lambda (template.yaml). From the repo root:
#
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-lambda.ps1           # later deploys
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-lambda.ps1 -Guided   # first deploy
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-lambda.ps1 -Stage dev  # the dev stack
#
# Normally GitHub Actions deploys (.github/workflows/deploy-backend.yml): a push to
# `dev` deploys dev, a push to `main` deploys prod. This script is the manual way.
#
# Needs: AWS CLI signed in (aws configure / aws sso login), AWS SAM CLI, and Docker
# Desktop running (builds the Linux arm64 wheels for pydantic and cryptography).
# Settings and secrets live in samconfig.toml (gitignored; see samconfig.example.toml).

param(
    [switch]$Guided,
    # A section of samconfig.toml: "default" is prod, "dev" is the dev stack.
    [ValidateSet("default", "dev")][string]$Stage = "default"
)

$ErrorActionPreference = "Stop"

function Invoke-Checked([string]$what, [scriptblock]$cmd) {
    & $cmd
    if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" }
}

$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    # Stage only the code and its requirements: backend/ also holds venv/ and .env,
    # which must never be packaged.
    $src = Join-Path $root "build\lambda-src"
    if (Test-Path $src) { Remove-Item -Recurse -Force $src }
    New-Item -ItemType Directory -Force $src | Out-Null
    Copy-Item -Recurse (Join-Path $root "backend\app") (Join-Path $src "app")
    Copy-Item (Join-Path $root "backend\requirements.txt") $src
    Get-ChildItem $src -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force

    Invoke-Checked "sam build" { sam build --use-container --config-env $Stage }
    if ($Guided) {
        Invoke-Checked "sam deploy" { sam deploy --guided --config-env $Stage }
    } else {
        Invoke-Checked "sam deploy" { sam deploy --config-env $Stage }
    }

    Write-Host ""
    Write-Host "Deployed. Stack outputs (API URL, webhook URLs, dashboard):"
    $stack = if ($Stage -eq "dev") { "gitpulse-dev" } else { "gitpulse" }
    $region = (Select-String -Path samconfig.toml -Pattern 'region\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value
    aws cloudformation describe-stacks --stack-name $stack --region $region --query "Stacks[0].Outputs" --output table
}
finally {
    Pop-Location
}
