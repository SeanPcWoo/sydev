import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { WorkspaceScanner } from './workspace-scanner.js';

describe('WorkspaceScanner', () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('识别 RealEvo-IDE 工程（.project + Makefile）与 RealEvo 4.x 工程（.rlproject/），跳过其它目录', () => {
    root = mkdtempSync(join(tmpdir(), 'sydev-scan-'));
    mkdirSync(join(root, 'ide-proj'));
    writeFileSync(join(root, 'ide-proj', '.project'), '');
    writeFileSync(join(root, 'ide-proj', 'Makefile'), '');
    mkdirSync(join(root, 'rs4-cmake', '.rlproject'), { recursive: true });
    mkdirSync(join(root, 'only-makefile'));
    writeFileSync(join(root, 'only-makefile', 'Makefile'), '');
    mkdirSync(join(root, '.realevo', '.rlproject'), { recursive: true });

    const names = new WorkspaceScanner(root).scan().map((project) => project.name).sort();
    expect(names).toEqual(['ide-proj', 'rs4-cmake']);
  });
});
