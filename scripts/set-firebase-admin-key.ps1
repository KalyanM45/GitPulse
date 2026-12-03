# Store a Firebase service account key so admins can set members' passwords on /admin.
#
#   1. Firebase console → Project settings → Service accounts → Generate new private key
#   2. powershell -ExecutionPolicy Bypass -File scripts\set-firebase-admin-key.ps1 -KeyFile <path-to-downloaded.json>
#
# The key goes into SSM Parameter Store as an encrypted SecureString that only the
# API function can read; the downloaded file is deleted afterwards. To switch the
# feature off again: aws ssm delete-parameter --name /gitpulse/firebase-admin-key

param(
    [Parameter(Mandatory = $true)][string]$KeyFile,
    [string]$Stack = "gitpulse",
    [string]$Region = "ap-south-1",
    [switch]$KeepFile
)

$ErrorActionPreference = "Stop"

$path = (Resolve-Path $KeyFile).Path
$key = Get-Content $path -Raw | ConvertFrom-Json
if (-not $key.private_key -or -not $key.client_email) {
    throw "$KeyFile isn't a service account key (no private_key / client_email)."
}

$name = "/$Stack/firebase-admin-key"
aws ssm put-parameter --region $Region --name $name --type SecureString --overwrite --value "file://$path" --query Version --output text | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Couldn't store the key in SSM (exit code $LASTEXITCODE)." }
Write-Host "Stored as $name in $Region for $($key.client_email)."

if (-not $KeepFile) {
    Remove-Item $path -Force
    Write-Host "Deleted $path."
}
Write-Host "The API picks it up within 5 minutes: then Set password appears in each member's profile on /admin."
