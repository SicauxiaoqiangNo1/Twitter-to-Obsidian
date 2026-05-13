# Tweet to Obsidian - 本地备份
Set-Location $PSScriptRoot\..
$backupDir = "$PSScriptRoot\..\Twitter-to-Obsidian-backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Write-Host "📦 Backing up to: $backupDir" -ForegroundColor Cyan
Copy-Item -Path $PSScriptRoot -Destination $backupDir -Recurse -Exclude ".git", "node_modules"
Write-Host "✅ Backup complete: $backupDir" -ForegroundColor Green
