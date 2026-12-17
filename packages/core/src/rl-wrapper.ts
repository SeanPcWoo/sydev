import { spawn } from 'child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { ProgressReporter } from './progress-reporter.js';
import { REQUIRED_BASE_COMPONENTS } from './constants.js';
import { readByteText, writeByteText, toByteString, escapeReplacement } from './byte-text.js';
import {
  detectRealEvoFlavor,
  findStream4Root,
  mapVersionToStream4BaseType,
  parsePlatformRow,
  type RealEvoFlavor,
} from './realevo-flavor.js';

const RESEARCH_REPO = 'ssh://git@10.7.100.21:16783/sylixos/research/libsylixos.git';

export interface RlCommandResult {
  success: boolean;
  stdout?: string;
  stderr?: string;
  error?: string;
  fixSuggestion?: string;
}

export async function executeRlCommand(
  command: string,
  args: string[],
  progressReporter?: ProgressReporter,
  cwd?: string,
  timeoutMs: number | null = 120_000,
): Promise<RlCommandResult> {
  return new Promise((resolve) => {
    // 确保 cwd 目录存在
    if (cwd && !existsSync(cwd)) {
      mkdirSync(cwd, { recursive: true });
    }

    const proc = spawn(command, args, { cwd, env: process.env, shell: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = timeoutMs !== null && timeoutMs > 0
      ? setTimeout(() => {
          if (!settled) {
            settled = true;
            proc.kill('SIGTERM');
            resolve({
              success: false,
              stdout,
              stderr,
              error: `执行 ${command} 超时 (${timeoutMs / 1000}s)`,
              fixSuggestion: '命令执行时间过长，请检查网络或手动执行该命令排查问题',
            });
          }
        }, timeoutMs)
      : undefined;

    proc.stdout?.on('data', (data) => {
      stdout += data.toString();
      progressReporter?.emit('output', data.toString());
    });

    proc.stderr?.on('data', (data) => {
      stderr += data.toString();
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ success: true, stdout });
      } else {
        const { error, fixSuggestion } = parseRlError(stderr || stdout);
        resolve({ success: false, stdout, stderr, error, fixSuggestion });
      }
    });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        success: false,
        error: `执行 ${command} 命令失败: ${err.message}`,
        fixSuggestion: '请确认 RealEvo-Stream 已正确安装且 rl-workspace, rl-project, rl-device, rl-build 命令在 PATH 中'
      });
    });
  });
}

function parseRlError(output: string): { error: string; fixSuggestion: string } {
  if (output.includes('permission denied') || output.includes('权限不足')) {
    return {
      error: '权限不足',
      fixSuggestion: '请使用 sudo 运行或检查文件权限'
    };
  }
  if (output.includes('not found') || output.includes('不存在')) {
    return {
      error: '路径或文件不存在',
      fixSuggestion: '请检查路径是否正确，或先创建必要的目录'
    };
  }
  if (output.includes('version') || output.includes('版本')) {
    return {
      error: '版本不兼容',
      fixSuggestion: '请升级 RealEvo-Stream 到最新版本'
    };
  }
  return {
    error: output.trim() || '未知错误',
    fixSuggestion: '请查看错误信息或联系技术支持'
  };
}

export interface WorkspaceInitOptions {
  cwd: string;
  basePath: string;
  platform: string[] | string;
  version: string;
  createbase?: boolean;
  build?: boolean;
  debugLevel?: string;
  os?: string;
  arm64PageShift?: number;
  baseComponents?: string[];
  customRepo?: string;
  customBranch?: string;
  researchBranch?: string;
}

export interface ProjectCreateOptions {
  name: string;
  template?: string;
  type?: string;
  source?: string;
  branch?: string;
  debugLevel?: string;
  makeTool?: string;
  cwd?: string;
}

export interface DeviceAddOptions {
  name: string;
  ip: string;
  platform: string[];
  ssh?: number;
  telnet?: number;
  ftp?: number;
  gdb?: number;
  username?: string;
  password?: string;
  cwd?: string;
}

export class RlWrapper {
  constructor(
    private progressReporter: ProgressReporter,
    readonly flavor: RealEvoFlavor = detectRealEvoFlavor(),
  ) {}

  async initWorkspace(config: WorkspaceInitOptions): Promise<RlCommandResult> {
    if (this.flavor === 'stream4') {
      return this.initWorkspaceStream4(config);
    }

    this.progressReporter.emit('step', { name: '初始化 Workspace', progress: 0 });

    const isResearch = config.version === 'research';
    const isCustom = config.version === 'custom';
    const isCloneMode = isResearch || isCustom;

    const args = [
      'init',
      `--base=${config.basePath}`,
      `--platform=${Array.isArray(config.platform) ? config.platform.join(':') : config.platform}`,
      `--version=${isCloneMode ? 'lts_3.6.5' : config.version}`
    ];
    if (isCloneMode || config.createbase !== undefined) args.push(`--createbase=${isCloneMode ? true : config.createbase}`);
    if (config.build !== undefined || isCloneMode) args.push('--build=false');
    if (config.debugLevel) args.push(`--debug_level=${config.debugLevel}`);
    if (config.os) args.push(`--os=${config.os}`);

    const bootstrapResult = await executeRlCommand('rl-workspace', args, this.progressReporter, config.cwd);
    const expectedCloneBootstrapFailure = isCloneMode && !bootstrapResult.success && existsSync(join(config.cwd, '.realevo'));
    const bootstrapError = !bootstrapResult.success && !expectedCloneBootstrapFailure
      ? bootstrapResult.error ?? 'workspace 初始化失败'
      : undefined;

    if (bootstrapError && !canContinueWorkspacePostSteps(config)) {
      this.progressReporter.reportError(bootstrapResult.error ?? 'workspace 初始化失败');
      return bootstrapResult;
    }

    if (isCloneMode) {
      const cloneResult = await cloneLibsylixosForWorkspace(config, this.progressReporter);
      if (!cloneResult.success) {
        this.progressReporter.reportError(cloneResult.error ?? 'libsylixos 仓库替换失败');
        return cloneResult;
      }
    }

    if (config.cwd) {
      syncBaseConfigMkPlatforms(config.cwd, config.basePath, config.platform);
      syncWorkspaceConfig(config.cwd, config);
    }

    patchBaseMultiPlatformMk(config.basePath);
    dos2unixBaseMktemp(config.basePath);

    const postFailure = applyBaseCustomizations(config);
    if (postFailure) {
      return this.fail(postFailure);
    }

    let baseBuildResult: RlCommandResult | undefined;
    if (config.build) {
      baseBuildResult = await buildBaseAfterWorkspace(config, this.progressReporter);
      if (!baseBuildResult.success) {
        this.progressReporter.reportError(baseBuildResult.error ?? 'base 编译失败');
      }
    }

    if (bootstrapError || (baseBuildResult && !baseBuildResult.success)) {
      return combineWorkspaceInitResults(bootstrapResult, bootstrapError, baseBuildResult);
    }

    this.progressReporter.emit('step', { name: '初始化 Workspace', progress: 100 });
    if (bootstrapResult.success) {
      return baseBuildResult ?? bootstrapResult;
    }
    return {
      success: true,
      stdout: [bootstrapResult.stdout, baseBuildResult?.stdout].filter(Boolean).join('\n'),
      stderr: [bootstrapResult.stderr, baseBuildResult?.stderr].filter(Boolean).join('\n'),
    };
  }

  /**
   * RealEvo 4.x 初始化流程：
   * 1. `rl-workspace init` 先建出 .realevo（平台不被已装 Base 支持时，退回母版自带平台）
   * 2. `rl-base create --path=<basePath>` 从母版复制 Base（同样带平台回退），再把 config.mk 改成请求的平台
   * 3. custom/research 替换 libsylixos，然后做页大小、组件裁剪、jobserver、dos2unix 等后处理
   * 4. 需要编译时 `rl-base build`，成功后 `rl-workspace init --base=<basePath>` 把 workspace 指到新 Base
   */
  private async initWorkspaceStream4(config: WorkspaceInitOptions): Promise<RlCommandResult> {
    this.progressReporter.emit('step', { name: '初始化 Workspace', progress: 0 });

    const platforms = normalizePlatforms(config.platform);
    if (platforms.length === 0) {
      return this.fail({ success: false, error: '未指定目标平台', fixSuggestion: '请通过 --platforms 指定至少一个平台' });
    }

    const isCloneMode = config.version === 'research' || config.version === 'custom';
    const createBase = isCloneMode || config.createbase !== false;
    const baseType = mapVersionToStream4BaseType(config.version, config.customRepo);
    const fallbackPlatforms = readStream4TemplatePlatforms(baseType);
    const commonInitArgs: string[] = [];
    if (config.debugLevel) commonInitArgs.push(`--debug-level=${config.debugLevel}`);
    if (config.os) commonInitArgs.push(`--os=${config.os}`);

    // 1. 建出 .realevo；createBase=false 时 basePath 应是已编译 Base，直接指过去
    if (!createBase && !config.build) {
      const initResult = await executeRlCommand(
        'rl-workspace',
        ['init', `--arch=${platforms.join(':')}`, `--base=${config.basePath}`, ...commonInitArgs],
        this.progressReporter,
        config.cwd,
      );
      if (!initResult.success) return this.fail(initResult);
      syncWorkspaceConfig(config.cwd, config);
      this.progressReporter.emit('step', { name: '初始化 Workspace', progress: 100 });
      return initResult;
    }

    if (!existsSync(join(config.cwd, '.realevo', 'config.json'))) {
      const bootstrap = await this.runWithPlatformFallback(
        (arch) => ['init', `--arch=${arch}`, ...commonInitArgs],
        'rl-workspace',
        platforms,
        fallbackPlatforms,
        config.cwd,
      );
      if (!bootstrap.success) return this.fail(bootstrap);
    }

    // 2. 复制 Base 母版
    if (createBase) {
      const createResult = await this.runWithPlatformFallback(
        (arch) => {
          const args = ['create', `--type=${baseType}`, `--arch=${arch}`, `--path=${config.basePath}`];
          if (config.debugLevel) args.push(`--debug-level=${config.debugLevel}`);
          return args;
        },
        'rl-base',
        platforms,
        fallbackPlatforms,
        config.cwd,
      );
      if (!createResult.success) return this.fail(createResult);

      // 3. 替换内核 + 后处理
      if (isCloneMode) {
        const cloneResult = await cloneLibsylixosForWorkspace(config, this.progressReporter);
        if (!cloneResult.success) {
          return this.fail({ ...cloneResult, error: cloneResult.error ?? 'libsylixos 仓库替换失败' });
        }
      }

      applyPlatformsToBaseConfigMk(config.basePath, platforms);
      patchBaseMultiPlatformMk(config.basePath);
      dos2unixBaseMktemp(config.basePath);
      const postFailure = applyBaseCustomizations(config);
      if (postFailure) return this.fail(postFailure);
    }

    syncWorkspaceConfig(config.cwd, config);

    // 4. 编译并注册 Base
    if (config.build) {
      this.progressReporter.emit('step', { name: '编译 Base', progress: 0 });
      const buildResult = await executeRlCommand(
        'rl-base',
        ['build', `--path=${config.basePath}`],
        this.progressReporter,
        config.cwd,
        null,
      );
      if (!buildResult.success) {
        return this.fail({ ...buildResult, error: `base 编译失败: ${buildResult.error ?? '未知错误'}` });
      }
      this.progressReporter.emit('step', { name: '编译 Base', progress: 100 });

      const registerResult = await executeRlCommand(
        'rl-workspace',
        ['init', `--arch=${platforms.join(':')}`, `--base=${config.basePath}`, ...commonInitArgs],
        this.progressReporter,
        config.cwd,
      );
      if (!registerResult.success) return this.fail(registerResult);
    } else {
      this.progressReporter.emit('output',
        `Base 尚未编译。RealEvo 4.x 只接受已编译的 Base，请执行 sydev build base，编译完成后会自动把 workspace 指向 ${config.basePath}\n`);
    }

    this.progressReporter.emit('step', { name: '初始化 Workspace', progress: 100 });
    return { success: true };
  }

  /** 先用请求的第一个平台执行，若 RealEvo 4.x 报“没有 Base 支持平台”，改用母版自带平台重试 */
  private async runWithPlatformFallback(
    buildArgs: (arch: string) => string[],
    command: string,
    platforms: string[],
    fallbackPlatforms: string[],
    cwd: string,
  ): Promise<RlCommandResult> {
    const first = await executeRlCommand(command, buildArgs(platforms[0]), this.progressReporter, cwd);
    if (first.success) return first;

    const output = `${first.stdout ?? ''}\n${first.stderr ?? ''}`;
    const fallback = fallbackPlatforms.find((platform) => platform !== platforms[0]);
    if (!/没有 Base 支持平台|not supported/i.test(output) || !fallback) {
      return first;
    }

    this.progressReporter.emit('output',
      `${command}: 已装 Base 不支持 ${platforms[0]}，先按 ${fallback} 创建，随后改写为 ${platforms.join(' ')}\n`);
    return executeRlCommand(command, buildArgs(fallback), this.progressReporter, cwd);
  }

  private fail(result: RlCommandResult): RlCommandResult {
    this.progressReporter.reportError(result.error ?? '执行失败');
    return result;
  }

  async createProject(config: ProjectCreateOptions): Promise<RlCommandResult> {
    this.progressReporter.emit('step', { name: `创建项目 ${config.name}`, progress: 0 });

    const args = this.flavor === 'stream4'
      ? buildStream4ProjectArgs(config)
      : buildLegacyProjectArgs(config);

    const result = await executeRlCommand('rl-project', args, this.progressReporter, config.cwd, config.source ? 600_000 : 120_000);
    if (result.success) {
      this.progressReporter.emit('step', { name: `创建项目 ${config.name}`, progress: 100 });
    } else {
      this.progressReporter.reportError(result.error ?? `项目 ${config.name} 创建失败`);
    }
    return result;
  }

  async addDevice(config: DeviceAddOptions): Promise<RlCommandResult> {
    this.progressReporter.emit('step', { name: `添加设备 ${config.name}`, progress: 0 });

    const args = [
      'add',
      `--name=${config.name}`,
      `--ip=${config.ip}`,
      `--platform=${Array.isArray(config.platform) ? config.platform.join(':') : config.platform}`
    ];
    if (config.ssh !== undefined) args.push(`--ssh=${config.ssh}`);
    if (config.telnet !== undefined) args.push(`--telnet=${config.telnet}`);
    if (config.ftp !== undefined) args.push(`--ftp=${config.ftp}`);
    if (config.gdb !== undefined) args.push(`--gdb=${config.gdb}`);
    if (config.username) args.push(`--user=${config.username}`);
    if (config.password) args.push(`--password=${config.password}`);

    const result = await executeRlCommand('rl-device', args, this.progressReporter, config.cwd);
    if (result.success) {
      this.progressReporter.emit('step', { name: `添加设备 ${config.name}`, progress: 100 });
    } else {
      this.progressReporter.reportError(result.error ?? `设备 ${config.name} 添加失败`);
    }
    return result;
  }
}

function buildLegacyProjectArgs(config: ProjectCreateOptions): string[] {
  const args = [
    'create',
    `--name=${config.name}`
  ];
  // --source 和 --template 互斥，source 优先
  if (config.source) {
    args.push(`--source=${config.source}`);
    if (config.branch) args.push(`--branch=${config.branch}`);
    args.push('--quiet');
  } else {
    if (config.template) args.push(`--template=${config.template}`);
  }
  if (config.type) args.push(`--type=${config.type}`);
  if (config.debugLevel) args.push(`--debug-level=${config.debugLevel}`);
  if (config.makeTool) args.push(`--make-tool=${config.makeTool}`);
  return args;
}

/**
 * RealEvo 4.x：导入走 `rl-project import`（支持 git 地址 + --branch），
 * 新建走 `rl-project create --template=<类型>_<模板>`（如 cmake_app、realevo_ko）。
 */
export function buildStream4ProjectArgs(config: ProjectCreateOptions): string[] {
  if (config.source) {
    const args = ['import', `--source=${config.source}`, `--name=${config.name}`];
    if (config.branch) args.push(`--branch=${config.branch}`);
    if (config.type === 'cmake' || config.type === 'realevo') args.push(`--type=${config.type}`);
    if (config.debugLevel) args.push(`--debug-level=${config.debugLevel}`);
    if (config.makeTool) args.push(`--make-tool=${config.makeTool}`);
    return args;
  }

  const args = ['create', `--name=${config.name}`, `--template=${resolveStream4Template(config.template, config.type)}`];
  if (config.debugLevel) args.push(`--debug-level=${config.debugLevel}`);
  return args;
}

/** `app` + `cmake` → `cmake_app`；已是完整模板名（含下划线前缀 cmake_/realevo_）则原样使用 */
export function resolveStream4Template(template: string | undefined, type: string | undefined): string {
  const name = template?.trim() || 'app';
  if (/^(cmake|realevo)_/.test(name)) return name;
  const prefix = type === 'realevo' ? 'realevo' : 'cmake';
  return `${prefix}_${name}`;
}

/** 读取 RealEvo 4.x 母版 bases/<type>/config.mk 里声明的平台，用作“平台不受支持”时的回退 */
function readStream4TemplatePlatforms(baseType: string): string[] {
  const root = findStream4Root();
  const candidates = root ? [join(root, 'bases', baseType, 'config.mk')] : [];
  for (const configMk of candidates) {
    try {
      const match = readByteText(configMk).match(/^\s*PLATFORMS\s*[:?+]?=(.*)$/m);
      const platforms = normalizePlatforms((match?.[1] ?? '').trim().split(/\s+/));
      if (platforms.length > 0) return platforms;
    } catch {
      // 忽略
    }
  }
  return ['ARM64_GENERIC'];
}

/**
 * 把 Base config.mk 的 PLATFORMS 改成请求的平台，并按 platforms.mk 中第一个平台的定义同步
 * TOOLCHAIN_PREFIX / CPU_TYPE / FPU_TYPE（RealEvo 4.x 的 rl-base create 只按创建时的平台写这几项）。
 */
export function applyPlatformsToBaseConfigMk(basePath: string, platforms: string[]): boolean {
  const configMkPath = join(basePath, 'config.mk');
  if (!existsSync(configMkPath) || platforms.length === 0) return false;

  const content = readByteText(configMkPath);
  let next = setMakeVariable(content, 'PLATFORMS', platforms.join(' '));

  const platformsMkPath = join(basePath, 'platforms.mk');
  if (existsSync(platformsMkPath)) {
    const row = parsePlatformRow(readByteText(platformsMkPath), platforms[0]);
    if (row) {
      next = setMakeVariable(next, 'TOOLCHAIN_PREFIX', row.toolchainPrefix, false);
      next = setMakeVariable(next, 'CPU_TYPE', row.cpuType, false);
      if (row.fpuType !== 'auto') {
        next = setMakeVariable(next, 'FPU_TYPE', row.fpuType, false);
      }
    }
  }

  if (next === content) return false;
  writeByteText(configMkPath, next);
  return true;
}

/** 修改 `NAME := value` 形式的 make 变量（保留原赋值符）；不存在时 append=true 则追加 */
function setMakeVariable(content: string, name: string, value: string, append = true): string {
  const pattern = new RegExp(`^(\\s*${name}\\s*)([:?+]?=)[^\\r\\n]*`, 'm');
  const byteValue = escapeReplacement(toByteString(value));
  if (pattern.test(content)) {
    return content.replace(pattern, `$1$2 ${byteValue}`);
  }
  return append ? appendPlatformsLine(content, `${name} := ${toByteString(value)}`) : content;
}

/** 页大小与组件裁剪；失败时返回错误结果 */
function applyBaseCustomizations(config: WorkspaceInitOptions): RlCommandResult | undefined {
  try {
    applyArm64PageShiftToBase(config, { strict: true });
  } catch (err: any) {
    return {
      success: false,
      error: err.message,
      fixSuggestion: '请检查 base/libsylixos/SylixOS/config/cpu/cpu_cfg_arm64.h 是否存在且包含 LW_CFG_ARM64_PAGE_SHIFT 宏',
    };
  }

  try {
    applyBaseComponentsToBase(config, { strict: true });
  } catch (err: any) {
    return {
      success: false,
      error: err.message,
      fixSuggestion: '请检查 base/Makefile 的 COMPONENTS 变量，并确认所选组件名称存在于默认组件列表中',
    };
  }
  return undefined;
}


/**
 * 把 base/config.mk 的 PLATFORMS 同步为本次请求的平台；未传平台时回退读取 .realevo/config.json。
 * Base 路径优先取 .realevo/config.json 的 base（旧版 rl-workspace 可能改写 Base 位置），其次用传入的 basePath。
 */
function syncBaseConfigMkPlatforms(workspaceRoot: string, fallbackBasePath?: string, requestedPlatforms?: unknown): void {
  try {
    let platforms = normalizePlatforms(requestedPlatforms);
    let basePath = fallbackBasePath;

    const realevoConfigPath = join(workspaceRoot, '.realevo', 'config.json');
    if (existsSync(realevoConfigPath)) {
      const raw = JSON.parse(readFileSync(realevoConfigPath, 'utf-8')) as { base?: unknown; platforms?: unknown };
      if (platforms.length === 0) {
        platforms = normalizePlatforms(raw.platforms);
      }
      if (typeof raw.base === 'string' && raw.base.trim() && existsSync(join(raw.base.trim(), 'config.mk'))) {
        basePath = raw.base.trim();
      }
    }

    if (platforms.length === 0 || !basePath) {
      return;
    }

    const configMkPath = join(basePath, 'config.mk');
    if (!existsSync(configMkPath)) {
      return;
    }

    const content = readByteText(configMkPath);
    const nextContent = setMakeVariable(content, 'PLATFORMS', platforms.join(' '));
    if (nextContent !== content) {
      writeByteText(configMkPath, nextContent);
    }
  } catch {
    // 同步失败不影响 rl-workspace 原始执行结果，保持 best-effort。
  }
}

function syncWorkspaceConfig(workspaceRoot: string, config: WorkspaceInitOptions): void {
  const realevoDir = join(workspaceRoot, '.realevo');
  if (!existsSync(realevoDir)) {
    return;
  }

  const workspaceConfigPath = join(realevoDir, 'workspace.json');

  try {
    let existing: Record<string, unknown> = {};
    if (existsSync(workspaceConfigPath)) {
      existing = JSON.parse(readFileSync(workspaceConfigPath, 'utf-8')) as Record<string, unknown>;
    }

    const nextConfig: Record<string, unknown> = {
      ...existing,
      cwd: workspaceRoot,
      basePath: config.basePath,
      platform: normalizePlatforms(config.platform),
      version: config.version,
      createbase: config.createbase ?? false,
      build: config.build ?? false,
      debugLevel: config.debugLevel ?? 'release',
      os: config.os ?? 'sylixos',
    };

    if (config.customRepo?.trim()) {
      nextConfig.customRepo = config.customRepo.trim();
    } else {
      delete nextConfig.customRepo;
    }

    if (config.customBranch?.trim()) {
      nextConfig.customBranch = config.customBranch.trim();
    } else {
      delete nextConfig.customBranch;
    }

    if (config.researchBranch?.trim()) {
      nextConfig.researchBranch = config.researchBranch.trim();
    } else {
      delete nextConfig.researchBranch;
    }

    if (config.arm64PageShift !== undefined) {
      nextConfig.arm64PageShift = config.arm64PageShift;
    } else {
      delete nextConfig.arm64PageShift;
    }

    const normalizedBaseComponents = normalizeBaseComponents(config.baseComponents);
    if (normalizedBaseComponents?.length) {
      nextConfig.baseComponents = normalizedBaseComponents;
    } else {
      delete nextConfig.baseComponents;
    }

    writeFileSync(workspaceConfigPath, JSON.stringify(nextConfig, null, 2), 'utf-8');
  } catch {
    // workspace.json 同步失败不影响主流程。
  }
}

async function cloneLibsylixosForWorkspace(
  config: WorkspaceInitOptions,
  progressReporter: ProgressReporter
): Promise<RlCommandResult> {
  const cloneRepo = config.version === 'research' ? RESEARCH_REPO : config.customRepo?.trim();
  const cloneBranch = config.customBranch?.trim() || config.researchBranch?.trim() || 'master';

  if (!cloneRepo) {
    return {
      success: false,
      error: '缺少 libsylixos 仓库地址',
      fixSuggestion: 'custom 版本请提供 customRepo，research 版本请检查默认仓库配置',
    };
  }

  const libsylixosPath = join(config.basePath, 'libsylixos');
  if (existsSync(libsylixosPath)) {
    rmSync(libsylixosPath, { recursive: true, force: true });
  }

  mkdirSync(config.basePath, { recursive: true });
  const cloneResult = await executeRlCommand(
    'git',
    ['clone', '-b', cloneBranch, cloneRepo, 'libsylixos'],
    progressReporter,
    config.basePath,
    300_000,
  );

  if (!cloneResult.success) {
    return {
      ...cloneResult,
      error: `clone libsylixos 仓库失败: ${cloneResult.error ?? '未知错误'}`,
    };
  }

  return cloneResult;
}

async function buildBaseAfterWorkspace(
  config: WorkspaceInitOptions,
  progressReporter: ProgressReporter
): Promise<RlCommandResult> {
  const baseMakefilePath = join(config.basePath, 'Makefile');
  if (!existsSync(baseMakefilePath)) {
    return {
      success: false,
      error: `未找到 base Makefile: ${baseMakefilePath}`,
      fixSuggestion: '请确认 base 已构造完成，再执行 make all 编译',
    };
  }

  progressReporter.emit('step', { name: '编译 Base', progress: 0 });
  const result = await executeRlCommand('make', ['all'], progressReporter, config.basePath, null);
  if (result.success) {
    progressReporter.emit('step', { name: '编译 Base', progress: 100 });
  }
  return result;
}

function canContinueWorkspacePostSteps(config: WorkspaceInitOptions): boolean {
  return existsSync(join(config.cwd, '.realevo')) || existsSync(join(config.basePath, 'Makefile'));
}

function combineWorkspaceInitResults(
  bootstrapResult: RlCommandResult,
  bootstrapError: string | undefined,
  baseBuildResult?: RlCommandResult
): RlCommandResult {
  if (bootstrapError && baseBuildResult && !baseBuildResult.success) {
    return {
      success: false,
      error: `${bootstrapError}；base 编译失败: ${baseBuildResult.error ?? '未知错误'}`,
      stdout: [bootstrapResult.stdout, baseBuildResult.stdout].filter(Boolean).join('\n'),
      stderr: [bootstrapResult.stderr, baseBuildResult.stderr].filter(Boolean).join('\n'),
      fixSuggestion: baseBuildResult.fixSuggestion ?? bootstrapResult.fixSuggestion,
    };
  }

  if (bootstrapError) {
    if (baseBuildResult === undefined) {
      return {
        success: false,
        error: bootstrapError,
        stdout: bootstrapResult.stdout,
        stderr: bootstrapResult.stderr,
        fixSuggestion: bootstrapResult.fixSuggestion,
      };
    }
    return {
      success: false,
      error: `${bootstrapError}（已继续执行 base 编译${baseBuildResult.success ? '并成功' : ''}）`,
      stdout: [bootstrapResult.stdout, baseBuildResult.stdout].filter(Boolean).join('\n'),
      stderr: [bootstrapResult.stderr, baseBuildResult.stderr].filter(Boolean).join('\n'),
      fixSuggestion: bootstrapResult.fixSuggestion,
    };
  }

  return {
    success: false,
    error: `base 编译失败: ${baseBuildResult?.error ?? '未知错误'}`,
    stdout: baseBuildResult?.stdout,
    stderr: baseBuildResult?.stderr,
    fixSuggestion: baseBuildResult?.fixSuggestion,
  };
}

export function applyArm64PageShiftToBase(
  config: Pick<WorkspaceInitOptions, 'basePath' | 'platform' | 'arm64PageShift'>,
  options?: { strict?: boolean }
): boolean {
  if (config.arm64PageShift === undefined || !hasArm64Platform(config.platform)) {
    return false;
  }

  const headerPath = join(config.basePath, 'libsylixos', 'SylixOS', 'config', 'cpu', 'cpu_cfg_arm64.h');
  if (!existsSync(headerPath)) {
    if (options?.strict) {
      throw new Error(`未找到 ARM64 配置头文件: ${headerPath}`);
    }
    return false;
  }

  const content = readByteText(headerPath);
  const match = content.match(/^(\s*#\s*define\s+LW_CFG_ARM64_PAGE_SHIFT\s+)(\d+)(\b.*)$/m);
  if (!match) {
    if (options?.strict) {
      throw new Error(`未找到 LW_CFG_ARM64_PAGE_SHIFT 宏: ${headerPath}`);
    }
    return false;
  }

  if (match[2] === String(config.arm64PageShift)) {
    return false;
  }

  const nextContent = content.replace(
    /^(\s*#\s*define\s+LW_CFG_ARM64_PAGE_SHIFT\s+)\d+(\b.*)$/m,
    `$1${config.arm64PageShift}$2`
  );
  writeByteText(headerPath, nextContent);
  return true;
}

export function applyBaseComponentsToBase(
  config: Pick<WorkspaceInitOptions, 'basePath' | 'baseComponents'>,
  options?: { strict?: boolean }
): boolean {
  const selectedComponents = normalizeBaseComponents(config.baseComponents);
  if (!selectedComponents?.length) {
    return false;
  }

  const makefilePath = join(config.basePath, 'Makefile');
  if (!existsSync(makefilePath)) {
    if (options?.strict) {
      throw new Error(`未找到 base Makefile: ${makefilePath}`);
    }
    return false;
  }

  const content = readByteText(makefilePath);
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const componentsBlockRange = findBaseComponentsBlock(lines);

  if (!componentsBlockRange) {
    if (options?.strict) {
      throw new Error(`未找到 Makefile 中的 COMPONENTS 变量: ${makefilePath}`);
    }
    return false;
  }

  const availableComponents = extractBaseComponents(lines.slice(componentsBlockRange.start, componentsBlockRange.end));
  if (availableComponents.length === 0) {
    if (options?.strict) {
      throw new Error(`未解析到 base 默认组件列表: ${makefilePath}`);
    }
    return false;
  }

  const availableSet = new Set(availableComponents);
  const missingRequired = REQUIRED_BASE_COMPONENTS.filter((component) => !selectedComponents.includes(component));
  if (missingRequired.length > 0) {
    throw new Error(`Base 组件必须包含: ${missingRequired.join(', ')}`);
  }

  const missingComponents = selectedComponents.filter((component) => !availableSet.has(component));
  if (missingComponents.length > 0) {
    const availableText = availableComponents.join(', ');
    throw new Error(`未找到 base 组件: ${missingComponents.join(', ')}；可选组件: ${availableText}`);
  }

  const enabledComponents = availableComponents.filter((component) => selectedComponents.includes(component));
  const disabledComponents = availableComponents.filter((component) => !selectedComponents.includes(component));
  const nextBlock = buildBaseComponentsBlock(enabledComponents, disabledComponents);
  const nextLines = [
    ...lines.slice(0, componentsBlockRange.start),
    ...nextBlock,
    ...lines.slice(componentsBlockRange.end),
  ];
  const nextContent = nextLines.join(eol);

  if (nextContent === content) {
    return false;
  }

  writeByteText(makefilePath, nextContent);
  return true;
}

function normalizePlatforms(platforms: unknown): string[] {
  if (typeof platforms === 'string') {
    return platforms
      .split(/[:,]/)
      .map((platform) => platform.trim())
      .filter(Boolean);
  }

  if (!Array.isArray(platforms)) {
    return [];
  }

  const deduped = new Set<string>();
  for (const platform of platforms) {
    if (typeof platform !== 'string') continue;
    const normalized = platform.trim();
    if (!normalized) continue;
    deduped.add(normalized);
  }
  return [...deduped];
}

function hasArm64Platform(platforms: unknown): boolean {
  return normalizePlatforms(platforms).some((platform) => platform.startsWith('ARM64_'));
}

function normalizeBaseComponents(baseComponents: unknown): string[] | undefined {
  if (!Array.isArray(baseComponents)) {
    return undefined;
  }

  const deduped = new Set<string>();
  for (const component of baseComponents) {
    if (typeof component !== 'string') continue;
    const normalized = component.trim();
    if (!normalized) continue;
    deduped.add(normalized);
  }

  return deduped.size > 0 ? [...deduped] : undefined;
}

function findBaseComponentsBlock(lines: string[]): { start: number; end: number } | undefined {
  const start = lines.findIndex((line) => /^\s*COMPONENTS\s*:=/.test(line));
  if (start < 0) {
    return undefined;
  }

  let end = start + 1;
  while (end < lines.length && lines[end].trim() !== '') {
    end++;
  }

  return { start, end };
}

function extractBaseComponents(lines: string[]): string[] {
  const components: string[] = [];
  const seen = new Set<string>();

  for (const [index, rawLine] of lines.entries()) {
    const line = index === 0
      ? rawLine.replace(/^\s*COMPONENTS\s*:=\s*/, '')
      : rawLine;
    const cleaned = line
      .replace(/^\s*#\s*/, '')
      .replace(/\s*\\\s*$/, '')
      .trim();

    if (!cleaned) {
      continue;
    }

    const tokens = cleaned.split(/\s+/).filter(Boolean);
    if (tokens.length === 0 || tokens.some((token) => !/^[A-Za-z0-9_./-]+$/.test(token))) {
      continue;
    }

    for (const token of tokens) {
      if (seen.has(token)) {
        continue;
      }
      seen.add(token);
      components.push(token);
    }
  }

  return components;
}

function buildBaseComponentsBlock(enabledComponents: string[], disabledComponents: string[]): string[] {
  const lines = ['COMPONENTS :=  \\'];

  enabledComponents.forEach((component, index) => {
    const suffix = index === enabledComponents.length - 1 ? '' : ' \\';
    lines.push(`${component}${suffix}`);
  });

  disabledComponents.forEach((component) => {
    lines.push(`# ${component}`);
  });

  return lines;
}

/** 对单个 mk 文件内容应用 jobserver patch，返回 patch 后内容（未变化则返回原内容） */
function applyJobserverPatch(content: string): string {
  let next = content;

  // 1. 多平台 foreach recipe：\t@$(foreach ...,make → \t+@$(foreach ...,$( MAKE)
  next = next.replace(
    /^(\t)(@\$\(foreach [^,]+,[^,]+,)make\b/gm,
    '$1+$2$(MAKE)'
  );

  // 2. 单平台 foreach recipe：\t@$(foreach ...,$(foreach ..., make → 加 + 并替换 make
  next = next.replace(
    /^(\t)(@\$\(foreach [^,]+,[^,]+,\$\(foreach [^,]+,[^,]+,\s*)make\b/gm,
    '$1+$2$(MAKE)'
  );

  // 3. 单平台 for 循环 recipe：\t@for ... do make → \t+@for ... do $(MAKE)
  next = next.replace(
    /^(\t)(@for .+do )make\b/gm,
    '$1+$2$(MAKE)'
  );

  // 4. 单平台 SDK recipe：\tmake all/clean -j → \t$(MAKE) all/clean
  next = next.replace(
    /^\tmake (all|clean)[ \t]+-j\d*[ \t]*$/gm,
    '\t$(MAKE) $1'
  );

  return next;
}

/**
 * 修补 base 的 Makefile 和 multi-platform.mk，使 make jobserver 能正常传递并行度。
 */
export function patchBaseMultiPlatformMk(basePath: string): boolean {
  const targets = [
    join(basePath, 'Makefile'),
    join(basePath, 'libsylixos', 'SylixOS', 'mktemp', 'multi-platform.mk'),
  ];

  let anyChanged = false;
  for (const mkPath of targets) {
    if (!existsSync(mkPath)) continue;
    const content = readByteText(mkPath);
    const next = applyJobserverPatch(content);
    if (next !== content) {
      writeByteText(mkPath, next);
      anyChanged = true;
    }
  }

  return anyChanged;
}

/**
 * 递归对目录下所有文件执行 dos2unix（将 CRLF 转为 LF）。
 */
export function dos2unixRecursive(dirPath: string): void {
  if (!existsSync(dirPath)) return;
  for (const entry of readdirSync(dirPath)) {
    const fullPath = join(dirPath, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      dos2unixRecursive(fullPath);
    } else if (st.isFile()) {
      const content = readFileSync(fullPath);
      if (content.includes('\r\n')) {
        writeFileSync(fullPath, Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
      }
    }
  }
}

/**
 * 对 base/libsylixos/SylixOS/mktemp 目录递归执行 dos2unix。
 * rl-workspace 生成的 mktemp 模板文件可能含 CRLF 换行，会导致编译异常。
 */
export function dos2unixBaseMktemp(basePath: string): void {
  const mktempDir = join(basePath, 'libsylixos', 'SylixOS', 'mktemp');
  dos2unixRecursive(mktempDir);
}

function appendPlatformsLine(content: string, platformsLine: string): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  if (content.length === 0) {
    return `${platformsLine}${eol}`;
  }
  return content.endsWith('\n')
    ? `${content}${platformsLine}${eol}`
    : `${content}${eol}${platformsLine}${eol}`;
}
