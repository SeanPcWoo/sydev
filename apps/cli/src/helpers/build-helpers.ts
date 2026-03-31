import chalk from 'chalk';
import type { BuildProjectResult } from '@sydev/core/build-runner.js';
import type { ScannedProject } from '@sydev/core/workspace-scanner.js';

/** 解析 -- 之后的透传参数 */
export function parseExtraArgs(): string[] {
  const dashDashIdx = process.argv.indexOf('--');
  if (dashDashIdx === -1) return [];
  return process.argv.slice(dashDashIdx + 1);
}

/** 格式化耗时 */
export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 打印编译错误摘要 */
export function printErrorSummary(result: BuildProjectResult): void {
  const lines = result.errorLines ?? [];
  console.error(chalk.red('✗ 编译失败') + chalk.dim(` (${lines.length} 个错误)`));
  for (const line of lines) {
    console.error(chalk.red('  > ' + line));
  }
}

/** 交互式选择工程（checkbox 多选） */
export async function selectProjects(
  availableProjects: ScannedProject[],
  actionLabel: string
): Promise<ScannedProject[]> {
  const { default: inquirer } = await import('../utils/inquirer.js');
  const { selected } = await inquirer.prompt([{
    type: 'checkbox',
    name: 'selected',
    message: `选择要${actionLabel}的工程：`,
    choices: availableProjects.map((p) => ({ name: p.name, value: p })),
    validate: (answer: readonly unknown[]) => answer.length > 0 ? true : '请至少选择一个',
  }]);

  if (!selected || selected.length === 0) {
    console.log(chalk.dim('未选择，退出。'));
    process.exit(0);
  }

  return selected;
}
