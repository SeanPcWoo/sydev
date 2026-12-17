# sydev

sydev 是一个面向 SylixOS 开发环境的命令行工具，用于初始化 workspace、创建项目、管理设备、编译、上传，以及把整套配置保存成模板或 JSON 文件。

## 安装

```bash
npm install -g @haawpc/sydev
```

查看安装结果：

```bash
sydev --version
sydev --help
```

## 环境要求

- Node.js `>= 18`
- RealEvo-Stream 已安装，且 `rl` / `rl-workspace` / `rl-project` 等命令可用
- 同时支持旧版 RealEvo-Stream 与 RealEvo 4.x（`rl-base`），按 PATH 自动识别，差异见 [docs/REALEVO4.md](./docs/REALEVO4.md)
- 执行 `workspace`、`project`、`device`、`template apply`、`init` 时，需要在本机具备对应的 SylixOS/RealEvo 环境
- `build`、`clean`、`rebuild`、`upload` 需要在有效 workspace 根目录中运行

## 快速开始

### 1. 初始化 workspace

```bash
sydev workspace init
```

### 2. 创建项目

```bash
sydev project create
```

### 3. 添加目标设备

```bash
sydev device add
```

### 4. 编译项目

```bash
sydev build
sydev build libcpu
```

### 5. 上传产物

```bash
sydev upload
sydev upload libcpu --device board1
```

## 命令总览

| 命令 | 说明 |
| --- | --- |
| `sydev workspace` | 初始化 workspace，或检查当前目录是否已经初始化 |
| `sydev project` | 创建项目，列出当前 workspace 中的项目 |
| `sydev device` | 添加设备，列出当前 workspace 可见的设备 |
| `sydev build` | 编译单个项目，或交互式选择多个项目/构建模板 |
| `sydev clean` | 清理单个项目，或交互式选择多个项目 |
| `sydev rebuild` | 先 clean 再 build |
| `sydev upload` | 上传单个、多个或全部项目产物到设备 |
| `sydev template` | 管理全局配置模板，支持导入、导出、应用 |
| `sydev init` | 从完整 JSON 配置文件一次性初始化 workspace + projects + devices |

## 常见工作流

### 交互式日常使用

```bash
sydev workspace init
sydev project create
sydev device add
sydev build
sydev upload
```

### 非交互式脚本/CI

```bash
sydev workspace init --config workspace.json
sydev project create --config project.json
sydev device add --config device.json
sydev template apply env.json --cwd /path/to/ws --base-path /path/to/base -y
```

### 从当前 workspace 导出并复用配置

```bash
sydev template export -o sydev-config.json
sydev template import sydev-config.json
sydev template apply sydev-config.json --cwd /path/to/new-ws --base-path /path/to/new-base -y
```

## 更新日志

### 0.5.0

- 支持 RealEvo 4.x（rl-stream）：按 PATH 自动识别（也可用 `SYDEV_RL_FLAVOR=legacy|stream4` 指定），`workspace init` 改走 `rl-base create/build` + `rl-workspace init --base`，`project create` 改走 `rl-project import/create`，`.sydev/Makefile` 改用 `rl-project build` / `rl-base build`
- RealEvo 4.x 下母版不支持请求的平台（如 ecs 母版的 `ARM64_A55`）时，先按母版平台创建，再改写 `config.mk` 的 `PLATFORMS` / `TOOLCHAIN_PREFIX` / `CPU_TYPE` / `FPU_TYPE`
- 修复 `sydev workspace init --version <v>` 被全局 `--version` 吞掉、只打印版本号的问题
- 修复 `workspace init` 同步 base `PLATFORMS` 时读取旧 `.realevo/config.json`、未使用本次请求平台的问题
- 修改 `config.mk`、`cpu_cfg_arm64.h`、base `Makefile`、`multi-platform.mk` 及 dos2unix 时按字节读写，不再把 GB2312 中文注释改成乱码
- `.sydev/Makefile` 的 `bear` 改为可选（`$(SYDEV_BEAR)`），未安装 bear 时也能编译
- 工程扫描同时识别 `.rlproject/`（RealEvo 4.x 工程）；工程模板支持 `bsp` 及 `cmake_app` 这类完整模板名
- base 路径优先读取 `.realevo/workspace.json` 的 `basePath`

### 0.4.16

- `workspace init`、`project create`、`device add` 在非交互模式下不再重复打印配置摘要，也不再触发确认流程
- 非交互模式只保留实际执行输出，便于脚本调用和 CI 日志阅读

### 0.4.15

- workspace/template 创建 base 后自动对 `base/libsylixos/SylixOS/mktemp` 目录递归执行 dos2unix，修复 CRLF 换行导致编译异常
- build base 时若触发 jobserver patch 也同步执行 dos2unix

### 0.4.14

- 修复 upload 命令循环中事件监听器泄漏（进度输出重复）
- 修复设备端口为 0 时被错误当作未配置的 bug
- 修复 FTP 连接在异常路径未正确释放的资源泄漏
- BuildRunner/UploadRunner 不再修改调用方传入的工程数组
- config-reader 区分”文件不存在”和”文件解析失败”
- 提取 build/clean/rebuild 共享逻辑，减少代码重复
- 补齐 core package 缺失的模块导出

### 0.4.13

- 恢复 `MULTI_PLATFORM_BUILD` / `PLATFORM_NAME` 同步逻辑
- 新增 `patchBaseMultiPlatformMk()`：修补 base Makefile，确保 `-j` 并行度通过 jobserver 正确传递
- `workspace init` 时自动执行 patch；`sydev build base -- -j<N>` 时自动检测并 patch
- `lts_3.6.5_compiled` 版本跳过页大小、编译组件、是否编译三个交互问题
- 修复 `baseComponents` 全选或全不选时错误触发 validate 提示

### 0.4.12

- `workspace init`、`sydev init --config`、`template apply` 都支持 ARM64 页大小配置与 Base 编译组件裁剪
- ARM64 页大小会在 base 构造完成且 `libsylixos` 就绪后，再修改 `libsylixos/SylixOS/config/cpu/cpu_cfg_arm64.h`
- Base 若选择编译，`rl-workspace` 阶段始终按”不编译”构造，待 base 准备完成后再进入 base 目录执行 `make all`
- Base 编译组件交互列表与非交互配置都支持部分编译；`libsylixos` 固定必选，`libcextern` 改为可选
- `template` 创建时的平台列表已与 `workspace init` / `device add` 使用同一套完整平台常量

## 两套“模板”要分清

### 配置模板：`sydev template`

`template` 命令管理的是 workspace / project / device / full 配置模板，存储在用户目录 `~/.sydev/templates/` 下。

典型用途：

- 保存一套可重复使用的环境配置
- 从 JSON 文件导入配置
- 在新目录中应用 `workspace` 或 `full` 配置
- 在已有 workspace 中复用 `project` 或 `device` 模板

### 构建模板：`sydev build`

`build` 命令还支持执行 `.sydev/Makefile` 中自定义的构建目标。它们通常以 `__` 开头，由 `sydev build` 识别和执行，不属于 `template` 子命令体系。

示例：

```makefile
SELF := $(firstword $(MAKEFILE_LIST))

__demo:
	$(MAKE) -f $(SELF) libcpu
	$(MAKE) -f $(SELF) libnet
```

执行：

```bash
sydev build __demo
```

## 文档导航

- [文档首页](./docs/README.md)
- [完整命令参考](./docs/COMMANDS.md)
- [配置文件参考](./docs/CONFIG_FILES.md)
- [Upload 使用指南](./docs/UPLOAD_GUIDE.md)
- [快速参考卡片](./docs/QUICK_REFERENCE.md)
- [Skill / IDE 集成指南](./docs/SKILL_INTEGRATION.md)

## 内置帮助

所有主命令和子命令都支持 `--help`：

```bash
sydev --help
sydev workspace init --help
sydev project create --help
sydev template apply --help
```

## 当前 workspace 的典型文件

```text
workspace/
├── .realevo/
│   ├── config.json
│   ├── workspace.json
│   ├── projects.json
│   └── devicelist.json
├── .sydev/
│   └── Makefile
├── project-a/
│   ├── .project
│   ├── Makefile
│   ├── config.mk
│   └── .reproject
└── project-b/
    ├── .project
    ├── Makefile
    ├── config.mk
    └── .reproject
```

说明：

- `build` / `clean` / `rebuild` / `upload` 默认把当前目录视为 workspace 根目录
- `project list`、`build`、`clean`、`rebuild` 等命令当前通过“一级子目录同时包含 `.project` 和 `Makefile`”来识别项目
- `.sydev/Makefile` 的工程 target 内部调用 `rl-build`，例如 `$(SYDEV_BEAR) rl-build build --project=<name>`；RealEvo 4.x 下为 `rl-project build`（`SYDEV_BEAR` 在装了 bear 时为 `bear --append --`，否则为空）
- `build` / `clean` / `rebuild` 执行前，会先把目标工程 `config.mk` 里的 `SYLIXOS_BASE_PATH` 同步成当前 workspace 的 base 路径
- `upload` / `device list` 会优先读取 `.realevo/devicelist.json`，若不存在再回退到 `.realevo/config.json`

## 更新文档的原则

这个仓库的文档以当前 CLI 行为为准，不保留已经移除或尚未实现的命令示例。若修改命令行接口，请同步更新：

- `README.md`
- `docs/COMMANDS.md`
- `docs/CONFIG_FILES.md`
- 受影响的专题文档
