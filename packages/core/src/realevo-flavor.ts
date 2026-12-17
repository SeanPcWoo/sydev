import { existsSync, readFileSync, realpathSync, statSync } from 'fs';
import { delimiter, dirname, join } from 'path';

/**
 * RealEvo 命令行的两代接口：
 * - legacy：RealEvo-Stream 旧版，`rl-workspace init --createbase/--build`、`rl-build`、`rl-project create --source`
 * - stream4：RealEvo 4.x（rl-stream），Base 由 `rl-base create/build` 管理，工程由 `rl-project import/build` 管理，没有 `rl-build`
 */
export type RealEvoFlavor = 'legacy' | 'stream4';

const FLAVOR_ENV = 'SYDEV_RL_FLAVOR';

/** 在 PATH 中查找可执行文件，返回绝对路径；找不到返回 undefined */
export function findOnPath(command: string, pathValue = process.env.PATH ?? ''): string | undefined {
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = join(dir, command + ext);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // 无权限等情况忽略
      }
    }
  }
  return undefined;
}

/**
 * 判断当前 PATH 上的 RealEvo 是哪一代。
 * 优先读环境变量 SYDEV_RL_FLAVOR（legacy | stream4）；
 * 否则：有 rl-build 视为 legacy；没有 rl-build 但有 rl-base 视为 stream4；都没有时按 legacy 处理。
 */
export function detectRealEvoFlavor(pathValue = process.env.PATH ?? ''): RealEvoFlavor {
  const forced = process.env[FLAVOR_ENV]?.trim().toLowerCase();
  if (forced === 'legacy' || forced === 'stream4') {
    return forced;
  }

  if (findOnPath('rl-build', pathValue)) {
    return 'legacy';
  }
  if (findOnPath('rl-base', pathValue)) {
    return 'stream4';
  }
  return 'legacy';
}

/** RealEvo 4.x 安装根目录（含 VERSION、bases/、compiler/）；rl-base 不在 PATH 时返回 undefined */
export function findStream4Root(pathValue = process.env.PATH ?? ''): string | undefined {
  const rlBase = findOnPath('rl-base', pathValue);
  if (!rlBase) return undefined;

  let resolved = rlBase;
  try {
    resolved = realpathSync(rlBase);
  } catch {
    // 保持原路径
  }

  const root = dirname(dirname(resolved));
  return existsSync(join(root, 'bases')) || existsSync(join(root, 'VERSION')) ? root : undefined;
}

/** 读取 RealEvo 4.x 根目录下 VERSION 文件中的 version=x.y.z */
export function readStream4Version(root: string | undefined): string | undefined {
  if (!root) return undefined;
  try {
    const content = readFileSync(join(root, 'VERSION'), 'utf-8');
    const match = content.match(/^version\s*=\s*(\d+\.\d+\.\d+)/m);
    return match?.[1];
  } catch {
    return undefined;
  }
}

/**
 * sydev 的 version 取值映射到 RealEvo 4.x `rl-base create --type` 的母版类型。
 * custom / research 克隆的 libsylixos 若来自 ecs 仓库则用 ecs 母版，否则用 lts 母版（与旧版 clone 模式一致）。
 */
export function mapVersionToStream4BaseType(version: string, customRepo?: string): 'default' | 'ecs' | 'lts' {
  switch (version) {
    case 'default':
      return 'default';
    case 'ecs_3.6.5':
      return 'ecs';
    case 'lts_3.6.5':
    case 'lts_3.6.5_compiled':
      return 'lts';
    case 'custom':
      return customRepo && /\/ecs\//i.test(customRepo) ? 'ecs' : 'lts';
    case 'research':
    default:
      return 'lts';
  }
}

/** 解析 base/platforms.mk 中某个平台的一行：`ARM64_A55 := aarch64-sylixos-elf- cortex-a55 reserve default` */
export function parsePlatformRow(
  platformsMkContent: string,
  platform: string,
): { toolchainPrefix: string; cpuType: string; fpuType: string } | undefined {
  const escaped = platform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = platformsMkContent.match(new RegExp(`^\\s*${escaped}\\s*:=\\s*(\\S+)\\s+(\\S+)\\s+(\\S+)\\s+(\\S+)`, 'm'));
  if (!match) return undefined;
  return { toolchainPrefix: match[1], cpuType: match[2], fpuType: match[4] };
}
