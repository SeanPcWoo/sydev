import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { spawn } from 'child_process';
import {
  RlWrapper,
  applyArm64PageShiftToBase,
  applyPlatformsToBaseConfigMk,
  buildStream4ProjectArgs,
  resolveStream4Template,
} from './rl-wrapper.js';
import { ProgressReporter } from './progress-reporter.js';
import {
  detectRealEvoFlavor,
  findStream4Root,
  mapVersionToStream4BaseType,
  parsePlatformRow,
  readStream4Version,
} from './realevo-flavor.js';

vi.mock('child_process');

type Step = { code: number; stdout?: string; onRun?: (args: string[]) => void };

/** 让每次 spawn 依次返回脚本中的结果，并记录 “命令 + 参数” */
function scriptSpawn(steps: Step[]): string[][] {
  const calls: string[][] = [];
  vi.mocked(spawn).mockImplementation(((command: string, args: string[]) => {
    calls.push([command, ...args]);
    const step = steps.shift() ?? { code: 0 };
    const proc = new EventEmitter() as any;
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.kill = vi.fn();
    setTimeout(() => {
      step.onRun?.(args);
      if (step.stdout) proc.stdout.emit('data', step.stdout);
      proc.emit('close', step.code);
    }, 0);
    return proc;
  }) as any);
  return calls;
}

/** 造一个假的 RealEvo 4.x 安装：<root>/bin/rl-base、VERSION、bases/ecs/config.mk */
function makeFakeStream4Root(dir: string): string {
  const root = join(dir, 'rs4');
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'bases', 'ecs'), { recursive: true });
  writeFileSync(join(root, 'VERSION'), 'version=4.0.1\ntoolchain=6.6.3\n');
  writeFileSync(join(root, 'bases', 'ecs', 'config.mk'), 'PLATFORMS := ARM64_GENERIC \r\n');
  for (const name of ['rl-base', 'rl-workspace', 'rl-project']) {
    const file = join(root, 'bin', name);
    writeFileSync(file, '#!/bin/sh\n');
    chmodSync(file, 0o755);
  }
  return root;
}

/** 模拟 rl-base create 复制出的 Base：config.mk（GB2312 注释 + CRLF）与 platforms.mk、cpu_cfg_arm64.h */
function writeFakeBase(basePath: string): void {
  mkdirSync(join(basePath, 'libsylixos', 'SylixOS', 'config', 'cpu'), { recursive: true });
  const gb = Buffer.from([0xce, 0xc4, 0xbc, 0xfe]); // “文件”
  writeFileSync(join(basePath, 'config.mk'), Buffer.concat([
    Buffer.from('# '), gb, Buffer.from('\r\nTOOLCHAIN_PREFIX := aarch64-sylixos-elf-\r\nFPU_TYPE := default\r\nCPU_TYPE := generic\r\nPLATFORMS := ARM64_GENERIC\r\n'),
  ]));
  writeFileSync(join(basePath, 'platforms.mk'),
    'ARM64_GENERIC      := aarch64-sylixos-elf-       generic         reserve                default\r\n'
    + 'ARM64_A55          := aarch64-sylixos-elf-       cortex-a55      reserve                default\r\n');
  writeFileSync(join(basePath, 'Makefile'), 'COMPONENTS :=  \\\nlibsylixos \\\nopenssl\n\nall:\n');
  writeFileSync(join(basePath, 'libsylixos', 'SylixOS', 'config', 'cpu', 'cpu_cfg_arm64.h'), Buffer.concat([
    Buffer.from('#define LW_CFG_ARM64_PAGE_SHIFT         12      /*  MMU '), Buffer.from([0xd2, 0xb3]), Buffer.from('  */\n'),
  ]));
}

describe('realevo-flavor', () => {
  let dir: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'sydev-flavor-')));
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('PATH 上只有 rl-base 时识别为 stream4，并读出安装根目录与版本', () => {
    const root = makeFakeStream4Root(dir);
    const pathValue = join(root, 'bin');
    vi.stubEnv('SYDEV_RL_FLAVOR', '');

    expect(detectRealEvoFlavor(pathValue)).toBe('stream4');
    expect(findStream4Root(pathValue)).toBe(root);
    expect(readStream4Version(root)).toBe('4.0.1');
  });

  it('PATH 上有 rl-build 时识别为 legacy；SYDEV_RL_FLAVOR 可强制指定', () => {
    const root = makeFakeStream4Root(dir);
    writeFileSync(join(root, 'bin', 'rl-build'), '#!/bin/sh\n');
    vi.stubEnv('SYDEV_RL_FLAVOR', '');
    expect(detectRealEvoFlavor(join(root, 'bin'))).toBe('legacy');

    vi.stubEnv('SYDEV_RL_FLAVOR', 'stream4');
    expect(detectRealEvoFlavor(join(root, 'bin'))).toBe('stream4');
  });

  it('version 映射到 rl-base 母版类型，custom 按仓库地址判断 ecs', () => {
    expect(mapVersionToStream4BaseType('ecs_3.6.5')).toBe('ecs');
    expect(mapVersionToStream4BaseType('lts_3.6.5_compiled')).toBe('lts');
    expect(mapVersionToStream4BaseType('custom', 'ssh://git@host:1/sylixos/ecs/libsylixos.git')).toBe('ecs');
    expect(mapVersionToStream4BaseType('custom', 'ssh://git@host:1/sylixos/lts/libsylixos.git')).toBe('lts');
    expect(mapVersionToStream4BaseType('research')).toBe('lts');
  });

  it('解析 platforms.mk 的平台行', () => {
    const row = parsePlatformRow('ARM64_A55          := aarch64-sylixos-elf-       cortex-a55      reserve                default\n', 'ARM64_A55');
    expect(row).toEqual({ toolchainPrefix: 'aarch64-sylixos-elf-', cpuType: 'cortex-a55', fpuType: 'default' });
    expect(parsePlatformRow('', 'ARM64_A55')).toBeUndefined();
  });
});

describe('Base 文件改写保留 GB2312 字节', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sydev-bytes-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('applyArm64PageShiftToBase 只改宏的数值，注释字节不变', () => {
    writeFakeBase(dir);
    const headerPath = join(dir, 'libsylixos', 'SylixOS', 'config', 'cpu', 'cpu_cfg_arm64.h');
    const before = readFileSync(headerPath);

    expect(applyArm64PageShiftToBase({ basePath: dir, platform: ['ARM64_A55'], arm64PageShift: 16 })).toBe(true);

    const after = readFileSync(headerPath);
    expect(after.length).toBe(before.length);
    expect(after.toString('latin1')).toBe(before.toString('latin1').replace(' 12 ', ' 16 '));
  });

  it('applyPlatformsToBaseConfigMk 改写 PLATFORMS 并按 platforms.mk 同步 CPU_TYPE，保留 CRLF 与中文注释', () => {
    writeFakeBase(dir);
    expect(applyPlatformsToBaseConfigMk(dir, ['ARM64_A55'])).toBe(true);

    const bytes = readFileSync(join(dir, 'config.mk'));
    expect(bytes.subarray(2, 6).equals(Buffer.from([0xce, 0xc4, 0xbc, 0xfe]))).toBe(true);
    const text = bytes.toString('latin1');
    expect(text).toContain('PLATFORMS := ARM64_A55\r\n');
    expect(text).toContain('CPU_TYPE := cortex-a55\r\n');
    expect(text).toContain('TOOLCHAIN_PREFIX := aarch64-sylixos-elf-\r\n');
  });
});

describe('RlWrapper（RealEvo 4.x）', () => {
  let dir: string;
  let workspace: string;
  let basePath: string;

  beforeEach(() => {
    vi.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'sydev-stream4-'));
    const root = makeFakeStream4Root(dir);
    vi.stubEnv('PATH', join(root, 'bin'));
    vi.stubEnv('SYDEV_RL_FLAVOR', '');
    workspace = join(dir, 'ws');
    basePath = join(workspace, '.realevo', 'base');
    mkdirSync(workspace, { recursive: true });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('默认按 PATH 识别为 stream4', () => {
    expect(new RlWrapper(new ProgressReporter()).flavor).toBe('stream4');
  });

  it('custom 内核 + 非母版平台：回退母版平台创建，替换 libsylixos，改写平台/页大小，编译后注册 Base', async () => {
    const unsupported = '[ERROR] 没有 Base 支持平台 ARM64_A55\n';
    const calls = scriptSpawn([
      { code: 2, stdout: unsupported },                                   // rl-workspace init --arch=ARM64_A55
      { code: 0, onRun: () => mkdirSync(join(workspace, '.realevo'), { recursive: true }) }, // 回退 ARM64_GENERIC
      { code: 2, stdout: unsupported },                                   // rl-base create --arch=ARM64_A55
      { code: 0, onRun: () => writeFakeBase(basePath) },                  // 回退 ARM64_GENERIC
      { code: 0 },                                                        // git clone（libsylixos 已由 writeFakeBase 模拟）
      { code: 0 },                                                        // rl-base build
      { code: 0 },                                                        // rl-workspace init --base
    ]);

    // git clone 会先删掉 libsylixos，再由 clone 重建；这里让 clone 步骤重新写回模拟内容
    const wrapper = new RlWrapper(new ProgressReporter());
    const originalSpawn = vi.mocked(spawn).getMockImplementation()!;
    vi.mocked(spawn).mockImplementation(((command: string, args: string[], options: any) => {
      if (command === 'git') {
        mkdirSync(join(basePath, 'libsylixos', 'SylixOS', 'config', 'cpu'), { recursive: true });
        writeFileSync(join(basePath, 'libsylixos', 'SylixOS', 'config', 'cpu', 'cpu_cfg_arm64.h'),
          '#define LW_CFG_ARM64_PAGE_SHIFT         12\n');
      }
      return originalSpawn(command, args, options);
    }) as any);

    const result = await wrapper.initWorkspace({
      cwd: workspace,
      basePath,
      platform: ['ARM64_A55'],
      version: 'custom',
      customRepo: 'ssh://git@host:1/sylixos/ecs/libsylixos.git',
      customBranch: 'fix/lwip',
      arm64PageShift: 16,
      debugLevel: 'release',
      os: 'sylixos',
      build: true,
    });

    expect(result.success).toBe(true);
    expect(calls).toEqual([
      ['rl-workspace', 'init', '--arch=ARM64_A55', '--debug-level=release', '--os=sylixos'],
      ['rl-workspace', 'init', '--arch=ARM64_GENERIC', '--debug-level=release', '--os=sylixos'],
      ['rl-base', 'create', '--type=ecs', '--arch=ARM64_A55', `--path=${basePath}`, '--debug-level=release'],
      ['rl-base', 'create', '--type=ecs', '--arch=ARM64_GENERIC', `--path=${basePath}`, '--debug-level=release'],
      ['git', 'clone', '-b', 'fix/lwip', 'ssh://git@host:1/sylixos/ecs/libsylixos.git', 'libsylixos'],
      ['rl-base', 'build', `--path=${basePath}`],
      ['rl-workspace', 'init', '--arch=ARM64_A55', `--base=${basePath}`, '--debug-level=release', '--os=sylixos'],
    ]);

    const configMk = readFileSync(join(basePath, 'config.mk'), 'latin1');
    expect(configMk).toContain('PLATFORMS := ARM64_A55');
    expect(configMk).toContain('CPU_TYPE := cortex-a55');
    expect(readFileSync(join(basePath, 'libsylixos', 'SylixOS', 'config', 'cpu', 'cpu_cfg_arm64.h'), 'utf-8'))
      .toContain('LW_CFG_ARM64_PAGE_SHIFT         16');

    const workspaceJson = JSON.parse(readFileSync(join(workspace, '.realevo', 'workspace.json'), 'utf-8'));
    expect(workspaceJson).toMatchObject({ basePath, version: 'custom', customBranch: 'fix/lwip', arm64PageShift: 16 });
  });

  it('不编译时只创建 Base，不注册（rs4 只接受已编译 Base）', async () => {
    mkdirSync(join(workspace, '.realevo'), { recursive: true });
    writeFileSync(join(workspace, '.realevo', 'config.json'), '{}');
    const calls = scriptSpawn([
      { code: 0, onRun: () => writeFakeBase(basePath) }, // rl-base create
    ]);

    const result = await new RlWrapper(new ProgressReporter()).initWorkspace({
      cwd: workspace,
      basePath,
      platform: ['ARM64_GENERIC'],
      version: 'ecs_3.6.5',
      build: false,
    });

    expect(result.success).toBe(true);
    expect(calls).toEqual([
      ['rl-base', 'create', '--type=ecs', '--arch=ARM64_GENERIC', `--path=${basePath}`],
    ]);
  });

  it('createbase=false 时直接把 workspace 指向已有 Base', async () => {
    const calls = scriptSpawn([{ code: 0 }]);
    const result = await new RlWrapper(new ProgressReporter()).initWorkspace({
      cwd: workspace,
      basePath: '/opt/base',
      platform: ['ARM64_A55', 'X86_64'],
      version: 'default',
      createbase: false,
    });

    expect(result.success).toBe(true);
    expect(calls).toEqual([['rl-workspace', 'init', '--arch=ARM64_A55:X86_64', '--base=/opt/base']]);
  });

  it('createProject：git 导入使用 rl-project import', async () => {
    const calls = scriptSpawn([{ code: 0 }]);
    const result = await new RlWrapper(new ProgressReporter()).createProject({
      name: 'bsprk3568',
      source: 'ssh://git@host:1/bsp/bsprk3568.git',
      branch: 'device_tree_version',
      makeTool: 'make',
      cwd: workspace,
    });

    expect(result.success).toBe(true);
    expect(calls).toEqual([[
      'rl-project', 'import', '--source=ssh://git@host:1/bsp/bsprk3568.git', '--name=bsprk3568',
      '--branch=device_tree_version', '--make-tool=make',
    ]]);
  });
});

describe('RealEvo 4.x 工程参数', () => {
  it('模板名映射为 <类型>_<模板>，完整模板名原样使用', () => {
    expect(resolveStream4Template('app', 'cmake')).toBe('cmake_app');
    expect(resolveStream4Template('ko', 'realevo')).toBe('realevo_ko');
    expect(resolveStream4Template('cmake_lib', 'realevo')).toBe('cmake_lib');
    expect(buildStream4ProjectArgs({ name: 'app1', template: 'app', type: 'cmake', debugLevel: 'debug' }))
      .toEqual(['create', '--name=app1', '--template=cmake_app', '--debug-level=debug']);
  });
});
