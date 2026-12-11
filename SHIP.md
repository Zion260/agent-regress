# 发布清单（3 步，约 10 分钟）

> 只剩你能做的事：GitHub 需要你的账号登录一次。其余已全部配好。

## 第 1 步：建空仓库（约 1 分钟）

打开 <https://github.com/new?name=agent-regress>

- **Repository name**：`agent-regress`
- **不要**勾 Add a README / .gitignore / license（仓库必须是空的）
- 点 **Create repository**

> 也可以直接双击项目里的 `发布到GitHub.bat`，它会自动帮你打开这个页面。

## 第 2 步：推送（约 2 分钟）

双击 `发布到GitHub.bat`，按提示输入：

- 用户名：`Zion260`
- 密码：**GitHub Personal Access Token**（输入时不显示，粘贴即可）

> 没有 Token？GitHub → 右上头像 → Settings → Developer settings → Personal access tokens →
> Tokens (classic) → Generate new token → 勾 `repo` → 生成后复制。**只显示一次**，先粘到记事本。

脚本会自动设好 origin、推送、并在成功后打开 Pages 设置页。

## 第 3 步：开启 Pages（约 1 分钟）

在打开的 Settings → Pages 页面里：

- **Build and deployment** → **Source** 选 `GitHub Actions`
- 去 Actions 标签页看 `pages` 工作流跑完（约 1 分钟）

站点地址：`https://Zion260.github.io/agent-regress/`

> 这个 workflow 不需要任何密钥：它跑的是确定性的脚本套件，生成静态站点。

## 第 4 步：截图（约 3 分钟）

双击 `截图清单.html`，按页内说明拍 3 张图（Win+Shift+S 框选）。

## 完成后自查

```bash
npm test                        # 30/30
git log --oneline               # 应有两个提交
```

`https://github.com/Zion260/agent-regress` 能打开，Pages 链接能打开。

---

## 如果推送失败

| 报错 | 原因 | 处理 |
| --- | --- | --- |
| `Authentication failed` | Token 过期 / 权限不足 | 重新生成，勾 `repo` |
| `Repository not found` | 仓库名或用户名不对，或仓库非空 | 确认 `Zion260/agent-regress`，且建仓时没勾 README |
| `Failed to connect` / timeout | 代理没开 | 打开代理软件，或确认能直连 github.com |
| `src refspec main does not match` | 分支名不是 main | 运行 `git branch -M main` 后重试 |
