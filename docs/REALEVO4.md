# RealEvo 4.x（rl-stream）支持

sydev 同时支持两代 RealEvo 命令行：

| | 旧版 RealEvo-Stream（legacy） | RealEvo 4.x（stream4） |
| --- | --- | --- |
| 建 Base | `rl-workspace init --createbase --build` | `rl-base create` + `rl-base build` |
| 工程编译 | `rl-build build/clean` | `rl-project build --step=...` |
| 导入 git 工程 | `rl-project create --source --branch` | `rl-project import --source --branch` |
| 新建工程 | `rl-project create --template --type` | `rl-project create --template=<类型>_<模板>` |
| 版本号 | `rl-workspace --version` | 安装根目录 `VERSION` 文件 |

## 如何判断用哪一套

sydev 启动时按 PATH 自动判断：

1. 环境变量 `SYDEV_RL_FLAVOR=legacy|stream4` 优先
2. PATH 上有 `rl-build` → legacy
3. 没有 `rl-build` 但有 `rl-base` → stream4
4. 都没有 → legacy

RealEvo 4.x 默认不在 PATH 上，使用前先导出，例如：

```bash
export PATH=~/rl-stream-test/rs4/bin:$PATH
```

## workspace init

命令和配置文件与旧版完全相同，sydev 内部按 4.x 的方式执行：

1. `rl-workspace init --arch=<平台>` 建出 `.realevo/`
2. `rl-base create --type=<母版> --arch=<平台> --path=<basePath>` 复制母版
3. `custom` / `research` 时克隆 libsylixos 替换内核
4. 改写 `base/config.mk` 的 `PLATFORMS`，并按 `platforms.mk` 同步 `TOOLCHAIN_PREFIX` / `CPU_TYPE` / `FPU_TYPE`；随后处理页大小、组件裁剪、jobserver、dos2unix
5. `--build` 时执行 `rl-base build`，成功后 `rl-workspace init --base=<basePath>` 把 workspace 指向新 Base

`version` 与母版的对应关系：

| version | rl-base 母版 |
| --- | --- |
| `default` | `default` |
| `ecs_3.6.5` | `ecs` |
| `lts_3.6.5` / `lts_3.6.5_compiled` | `lts` |
| `custom` | 仓库地址含 `/ecs/` 时用 `ecs`，否则 `lts` |
| `research` | `lts` |

### 母版不支持的平台

4.x 只接受母版 `config.mk` 里声明的平台（例如 ecs 母版只有 `ARM64_GENERIC`），即使 `platforms.mk` 里有 `ARM64_A55` 也会报“没有 Base 支持平台”。sydev 遇到这个错误时会先用母版自带平台创建，再把 `config.mk` 改写为你请求的平台，所以可以直接：

```bash
sydev workspace init --cwd /ws --base-path /ws/.realevo/base \
  --version custom \
  --custom-repo ssh://git@10.7.100.21:16783/sylixos/ecs/libsylixos.git \
  --custom-branch master \
  --platforms ARM64_A55 --arm64-page-shift 16 --build
```

### Base 必须编译后才能注册

4.x 的 `rl-workspace init --base` 只接受已编译的 Base。不带 `--build` 初始化时，Base 已创建但 `.realevo/config.json` 仍指向安装目录里的预编译 Base；sydev 以 `.realevo/workspace.json` 的 `basePath` 为准，执行 `sydev build base` 时会先 `rl-base build`，再自动 `rl-workspace init --base`。

## project create

```bash
# 导入 git 仓库（4.x 会 clone 到 workspace 下）
sydev project create --mode import --name bsprk3568 \
  --source ssh://git@10.7.100.21:16783/sylixos_bsp/arm_bsp/bsprk3568.git \
  --branch device_tree_version --make-tool make

# 新建工程：template + type 组合成 4.x 模板名
sydev project create --mode create --name app1 --template app --type cmake   # → cmake_app
sydev project create --mode create --name ko1 --template ko --type realevo   # → realevo_ko
sydev project create --mode create --name app2 --template cmake_app --type cmake  # 也可直接写完整模板名
```

4.x 自带的模板可用 `rl-template list` 查看（`cmake_app` / `cmake_lib` / `cmake_ko` / `cmake_bsp` / `realevo_ko` / `realevo_bsp`）。

## build / clean / rebuild

`.sydev/Makefile` 中：

| target | 4.x 下执行 |
| --- | --- |
| `<project>` | `rl-project build --project=<name> --step=check,config,build $(RL_BUILD_ARGS)` |
| `clean-<project>` | `rl-project build --project=<name> --step=clean $(RL_CLEAN_ARGS)` |
| `base` | `rl-base build --path=<base>` 后 `rl-workspace init --base=<base>` |

说明：

- `-j<N>` / `--jobs=<N>` 依旧会转换成 `--parallel=<N>`；`base` 目标会去掉 `-j`（`rl-base build` 不接受，自行决定并行度）
- 默认不执行 `install` 步骤：BSP 等工程的 `.reproject` 往往没有 `UploadPath`，`install` 会直接失败；上传请使用 `sydev upload`
- `.sydev/Makefile` 会 `export WORKSPACE_<工程名>=<路径>`，所以 BSP / 驱动工程 `config.mk` 里引用的 `$(WORKSPACE_libdrv_linux_compat)` 等变量在 `sydev build` 下可以解析；单独执行 `rl-project build` 时则不会
- 工程间有依赖（如 BSP 依赖兼容层、网卡驱动库）时，按依赖顺序编译，或写一个 `__xxx` 构建模板串起来

## 文件编码

SylixOS 的 `config.mk`、Makefile、头文件大多是 GB2312/GB18030 编码。sydev 修改这些文件（`SYLIXOS_BASE_PATH`、`PLATFORMS`、`LW_CFG_ARM64_PAGE_SHIFT`、`COMPONENTS`、jobserver 补丁、dos2unix）时按字节读写，只改目标行，中文注释保持原样。
