# Download and install/update the latest ChillGuysStudio/vscode-plus Windows x64 build.
param(
    [string]$Tag = "latest",
    [switch]$System
)

$ErrorActionPreference = "Stop"
$Repo = if ($env:VSCODE_PLUS_REPO) { $env:VSCODE_PLUS_REPO } else { "ChillGuysStudio/vscode-plus" }
$ApiUrl = if ($Tag -eq "latest") {
    "https://api.github.com/repos/$Repo/releases/latest"
} else {
    "https://api.github.com/repos/$Repo/releases/tags/$Tag"
}

$Release = Invoke-RestMethod -Uri $ApiUrl -Headers @{ "User-Agent" = "vscode-plus-updater" }
Write-Host "Release: $($Release.tag_name)"

$Pattern = if ($System) { "^VSCodeSetup-x64\.exe$" } else { "^VSCodeUserSetup-x64\.exe$" }
$Asset = $Release.assets | Where-Object { $_.name -match $Pattern } | Select-Object -First 1
if (-not $Asset) {
    throw "No matching Windows x64 installer asset found ($Pattern)."
}

$OutFile = Join-Path $env:TEMP $Asset.name
Write-Host "Downloading $($Asset.name)..."
Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $OutFile

Write-Host "Running installer..."
Start-Process -FilePath $OutFile -ArgumentList "/VERYSILENT /MERGETASKS=!runcode" -Wait

if (Get-Command code -ErrorAction SilentlyContinue) {
    code --uninstall-extension maxnoragami.realm-runner 2>$null | Out-Null
}

Write-Host "Done! Installed Visual Studio Code ($($Release.tag_name)) with Realm Runner built in."
