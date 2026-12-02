1\. 直接执行/allow的指令pattern：只读命令通过额外安全检查之后才会直接允许执行，无需用户确认
* 文件内容查看：cat, head, tail, wc, stat, strings, hexdump, od, nl
* 系统信息：id, uname, free, df, du, locale, groups, nproc
* 路径信息：basename, dirname, realpath, readlink
* 文本处理：cut, paste, tr, column, tac, rev, fold, expand, unexpand, fmt, comm, cmp, numfmt
* 文件比较：diff
* 布尔/杂项：true, false, sleep, which, type, expr, test, getconf, seq, tsort, pr
* 时间/系统：cal, uptime
* 回显：echo，受限正则，不允许命令替换等
* 当前目录/用户：pwd, whoami
* 版本查询：node -v, node --version, python --version (精确匹配)
* Docker跨平台：docker ps, docker images
* 搜索：grep, rg (ripgrep，带安全flag限制)
* Git只读：git diff, git status, git log, git blame, git ls-files, git config --get, git remote, git tag, git branch
* 额外安全检查：如果触发以下任一情况，命令不会被判定为只读，会回落到ask：
  * 包含 Windows UNC 路径（\\server\share）
  * 包含危险模式：反引号 `cmd`、$()、反斜杠转义操作符（bashCommandIsSafeAsync）
  * 复合命令中同时包含 cd 和 git（防止 cd /恶意目录 && git status 沙箱逃逸）
  * 当前目录是裸/被攻击的 git 仓库且执行 git 命令
  * 命令创建 git 内部文件（HEAD, objects/, refs/ 等）后又运行 git
  * 沙箱启用且当前目录非原始工作目录且执行 git 命令
  * 包含未引用的 glob 展开或 $ 变量（可能绕过正则检查）

2\. deny/ask规则：
* 危险shell命令：比如rm -rf/sudo/危险PowerShell/危险cmd
* 文件写入项目外或敏感路径需要用户判断，.pi/、.git/、shell配置等敏感路径触发safetyCheck

3\. 任何不在只读白名单中，且没有匹配用户配置的allow/deny/ask规则的shell命令，都会进入最终转换为ask需要用户确认