# Git 多账号管理方案

场景：主号推送代码，小号 (SicauxiaoqiangNo1) 仅用于 PicGo 图床。

---

## 方案一：SSH 多 Key（⭐ 推荐）

**原理**：不同 Host 别名绑定不同 SSH Key，Git 自动路由。

### 步骤

```powershell
# 1. 生成两个 key
ssh-keygen -t ed25519 -C "main@email.com" -f ~/.ssh/id_ed25519_main
ssh-keygen -t ed25519 -C "picgo@email.com" -f ~/.ssh/id_ed25519_picgo

# 2. 复制公钥，分别添加到对应 GitHub 账号的 Settings → SSH Keys
cat ~/.ssh/id_ed25519_main.pub   # → 主号
cat ~/.ssh/id_ed25519_picgo.pub  # → 小号

# 3. 编辑 ~/.ssh/config（如不存在则新建）
notepad ~/.ssh/config
```

`~/.ssh/config` 内容：

```
# 主号 - 默认，代码推送
Host github.com
    HostName github.com
    User git
    IdentityFile ~/.ssh/id_ed25519_main

# 小号 - 仅 PicGo
Host github-picgo
    HostName github.com
    User git
    IdentityFile ~/.ssh/id_ed25519_picgo
```

```powershell
# 4. 改仓库 remote 为 SSH
cd F:\Dev\Twitter-to-Obsidian
git remote set-url origin git@github.com:SicauxiaoqiangNo1/Twitter-to-Obsidian.git

# 5. 测试
ssh -T git@github.com          # 应返回主号用户名
ssh -T git@github-picgo         # 应返回小号用户名
```

> 要求主号被加为小号仓库的 Collaborator（Settings → Collaborators → Add people）

**优点**：一次配置永久生效，无明文密码，自动区分账号。
**缺点**：需要主号有仓库写权限。

---

## 方案二：Windows Credential Manager

**原理**：Git 使用 Windows 系统凭据管理器，按域名分别存储账号密码 / Token。

```powershell
# 1. 启用凭据管理器
git config --global credential.helper manager

# 2. 推送时弹出 Windows 登录窗口，输入主号的 GitHub 用户名 + PAT（或密码）
git push origin --tags
```

第一次推送会弹出凭据窗口，输入一次后 Windows 自动记住。之后切换账号：

```
控制面板 → 凭据管理器 → Windows 凭据 → 找到 git:https://github.com → 编辑
```

**优点**：Windows 原生，零配置文件，凭据加密存储。
**缺点**：换域名不方便（同一 `github.com` 只能存一份），需要主号是 Collaborator。

---

## 方案三：GitHub CLI (`gh`)

**原理**：`gh` 独立管理登录态，与 Git 的 credential 解耦。

```powershell
# 1. 安装 gh
winget install GitHub.cli

# 2. 用主号登录 gh
gh auth login
# 选择 GitHub.com → HTTPS → Login with a web browser
# 浏览器弹窗确认主号授权

# 3. 让 Git 使用 gh 做 credential helper
gh auth setup-git

# 4. 验证
gh auth status
```

之后 `git push` 自动使用 `gh` 存储的主号 Token，不再需要 Git 自己管密码。

**优点**：GitHub 官方工具，Token 权限可精细控制，同时还能用 `gh` 命令行管理 Issue/PR。
**缺点**：多装一个工具，`gh` 同一时间只能登一个账号。

---

## 方案四：GIT_ASKPASS 环境变量

**原理**：Git 需要密码时，调用你指定的脚本获取。

### 1. 创建脚本 `C:\Users\你的用户名\.git-askpass-main.cmd`

```batch
@echo off
echo ghp_你的主号Token
```

### 2. 设置环境变量（仅当前终端生效）

```powershell
$env:GIT_ASKPASS = "$env:USERPROFILE\.git-askpass-main.cmd"
git push
```

要永久生效，加到系统环境变量或在 PowerShell Profile 里设置。

### 3. 切换账号：改脚本内容或换个脚本路径

**优点**：灵活，可以按终端 session 切换身份。
**缺点**：Token 以明文存在脚本文件里（安全性差），环境变量需要手动管理。

---

## 方案五：Git `includeIf` 按目录切换身份

**原理**：根据仓库所在的目录路径，自动加载不同的 Git 配置。

### 1. 创建全局 `~/.gitconfig`

```ini
[user]
    name = Stark
    email = main@email.com

# 小号仓库的目录自动切换
[includeIf "gitdir:F:/Dev/Twitter-to-Obsidian/"]
    path = ~/.gitconfig-picgo
```

### 2. 创建 `~/.gitconfig-picgo`

```ini
[user]
    name = SicauxiaoqiangNo1
    email = picgo@email.com
```

这样，小号仓库的 commit 自动用小号身份署名。

配合方案一的 SSH Key，可以做到 commit 身份和推送身份都自动区分。

**优点**：按目录自动切换，零手动操作。
**缺点**：需要配合 SSH 或 credential manager 一起用。

---

## 方案对比

| 方案 | 安全性 | 便利性 | 多账号 | 推荐度 |
|------|--------|--------|--------|--------|
| SSH 多 Key | ⭐⭐⭐ | ⭐⭐⭐ | ⭐⭐⭐ | 最推荐 |
| Win 凭据管理器 | ⭐⭐⭐ | ⭐⭐⭐ | ⭐⭐ | 简单省事 |
| GitHub CLI | ⭐⭐⭐ | ⭐⭐⭐ | ⭐⭐ | 用 gh 就选它 |
| GIT_ASKPASS | ⭐ | ⭐⭐ | ⭐⭐⭐ | 不推荐 |
| includeIf | ⭐⭐⭐ | ⭐⭐⭐ | ⭐⭐⭐ | 配合 SSH 用 |

---

## 我的建议

**方案一（SSH）+ 方案五（includeIf）** 组合：

1. SSH 管推送身份 —— 主号 key 绑 `github.com`，小号 key 绑 `github-picgo`
2. `includeIf` 管 commit 署名 —— 切到小号仓库目录自动用小号 email

一次配好，之后 clone/push/commit 全部自动区分，完全不用操心了。
