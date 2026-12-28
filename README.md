# Rehearsal · 试讲

给 DeepSeek Harness（dsh）和 Pi 的单次讲解插件。适合复习时想把一个问题从头弄明白的场景。

```text
/rehearse 给每个进程划一块互不重叠的物理内存也能隔离，为什么还需要虚拟内存？
```

模型先写一份初稿，再根据对话预测你可能追问的地方，例如「进程要用的内存变大了怎么办？」。最多两轮问答后，它重新讲解最初的问题。初稿和模拟问答只用于本轮生成，下一条消息恢复普通模式。

## 在 dsh 安装

打开 dsh 侧边栏的「插件」，在安装外部组合包时粘贴下面的地址，确认来源并启用。若提示需要重启，请重启 dsh。

```text
https://github.com/hobbescalvin414-tech/rehearsal/releases/download/v0.2.0/dsh-rehearsal-0.2.0.tgz
```

打开新会话，在空输入框旁点击「试讲」或直接发送上面的命令。[发行包和版本说明](https://github.com/hobbescalvin414-tech/rehearsal/releases/latest)

## 从源码独立试用

需要 Node.js 22.18+、npm 和已安装的 [dsh](https://github.com/deepseek-ai/deepseek-harness)。已在 Windows 上用 dsh 0.2.1-rc.5 测试。

```sh
git clone https://github.com/hobbescalvin414-tech/rehearsal.git
cd rehearsal
npm ci
npm run dsh
```

启动器使用仓库里的 `.runtime` 作为独立的 dsh 主目录。首次启动请在界面里配置模型。点击空输入框旁的「试讲」再输入问题，或直接发送上面的命令。

## 用 Pi 试一下

在同一目录运行 `npm run pi`，使用 `/rehearse 问题`，或按 `Ctrl+Alt+R` 切换下一次试讲。已测试 Pi 1.12.0。

## 用量与隐私

- 一次完整试讲通常需要 6 次模型生成，工具、重试和宿主后台任务另计。额外调用可能不会全部显示在宿主的用量统计里。
- 对话上下文和中间问答会发送给你配置的模型服务。模拟追问和补充回答阶段不提供工具。dsh 的原始任务和 Pi 的最终回答仍使用宿主权限，建议用于讲解类问题。
- 内置中文追问提示词，开箱即可用。可用环境变量 `REHEARSAL_CODEX_CONFIG` 指向自定义 JSON 文件，例如 `{"prompt":"预测学习者最可能提出的一个追问，没有则返回空建议。"}`。也兼容已有的 `~/.rehearsal/codex-prediction.json`。

运行 `npm test` 做本地测试，`npm run check` 检查类型。欢迎在 [Issues](https://github.com/hobbescalvin414-tech/rehearsal/issues) 分享脱敏后的讲解对比。

[MIT License](LICENSE)
