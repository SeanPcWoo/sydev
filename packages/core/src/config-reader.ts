import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkspaceConfig } from './schemas/workspace-schema.js';
import type { ProjectConfig } from './schemas/project-schema.js';
import type { DeviceConfig } from './schemas/device-schema.js';

export interface WorkspaceStatus {
  configured: boolean;
  config?: WorkspaceConfig;
  path: string;
  /** 非空时表示配置文件存在但读取/解析失败 */
  error?: string;
}

export class ConfigReader {
  private cwd: string;

  constructor(cwd?: string) {
    this.cwd = cwd ?? process.cwd();
  }

  getWorkspaceStatus(): WorkspaceStatus {
    const configPath = join(this.cwd, '.realevo', 'workspace.json');
    if (!existsSync(configPath)) {
      return { configured: false, path: this.cwd };
    }
    try {
      const raw = readFileSync(configPath, 'utf-8');
      const config = JSON.parse(raw) as WorkspaceConfig;
      return { configured: true, config, path: this.cwd };
    } catch (err) {
      return {
        configured: false,
        path: this.cwd,
        error: `workspace.json 解析失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  getProjects(): ProjectConfig[] {
    const configPath = join(this.cwd, '.realevo', 'projects.json');
    if (!existsSync(configPath)) {
      return [];
    }
    try {
      const raw = readFileSync(configPath, 'utf-8');
      return JSON.parse(raw) as ProjectConfig[];
    } catch {
      return [];
    }
  }

  getDevices(): DeviceConfig[] {
    const configPath = join(this.cwd, '.sydev', 'devices.json');
    if (!existsSync(configPath)) {
      return [];
    }
    try {
      const raw = readFileSync(configPath, 'utf-8');
      return JSON.parse(raw) as DeviceConfig[];
    } catch {
      return [];
    }
  }
}
