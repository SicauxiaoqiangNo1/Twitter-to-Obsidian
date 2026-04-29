# Tweet to Obsidian v1.1 - Git snapshot
Set-Location $PSScriptRoot

if (-not (Test-Path .git)) {
    git init
}

git add -A

git commit -m @"
v1.1: PicGo + GitHub 图床集成

新增功能:
- PicGo 开关配置，支持将推文图片上传到 GitHub 图床
- jsDelivr CDN 加速链接自动转换
- PicGo 连通性测试
- 上传失败自动记录，PicGo 恢复后可一键重新上传
- Vault 扫描：自动发现 PicGo 连通前的历史遗留失败图片
- Fallback 机制：上传失败时使用 Twitter 原始 CDN 链接
- 修复: PicGo form-data 字段名为 files
"@

git tag -a v1.1-picgo -m "PicGo + GitHub 图床集成稳定版"

Write-Host "✅ Git snapshot created (commit + tag v1.1-picgo)" -ForegroundColor Green
