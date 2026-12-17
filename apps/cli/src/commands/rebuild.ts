import { Command } from 'commander';
import chalk from 'chalk';
import { BuildRunner } from '@sydev/core/build-runner.js';
import { WorkspaceScanner } from '@sydev/core/workspace-scanner.js';
import type { BuildProgressEvent } from '@sydev/core/build-runner.js';
import { parseExtraArgs, formatDuration, printErrorSummary, selectProjects } from '../helpers/build-helpers.js';

export const rebuildCommand = new Command('rebuild')
  .description('重新编译 SylixOS 工程（clean + build）')
  .argument('[project]', '工程名（精确匹配目录名）')
  .option('--quiet', '静默模式（不实时透传构建输出）')
  .allowUnknownOption()
  .addHelpText('after', `
示例:
  $ sydev rebuild                  # 交互式选择工程
  $ sydev rebuild libcpu           # 重新编译指定工程
  $ sydev rebuild libcpu -- --parallel=4   # 透传给 rl-build / rl-project build
  $ sydev rebuild base -- -j4      # 透传 make 参数给 base
`)
  .action(async (projectArg: string | undefined, opts: { quiet?: boolean }) => {
    const extraArgs = parseExtraArgs();
    const scanner = new WorkspaceScanner(process.cwd());
    const projects = scanner.scan();
    const runner = new BuildRunner(projects, process.cwd());
    const availableProjects = runner.getProjects();

    if (projectArg) {
      const found = availableProjects.find((p) => p.name === projectArg);
      if (!found) {
        console.error(chalk.red(`未找到工程 '${projectArg}'，运行 sydev rebuild 查看可用工程列表`));
        process.exit(1);
      }
      runner.ensureMakefile();
      runner.on('progress', (event: BuildProgressEvent) => {
        if (event.type === 'stdout-line') process.stdout.write(event.line + '\n');
        else if (event.type === 'stderr-line') process.stderr.write(event.line + '\n');
        else if (event.type === 'warning') console.log(chalk.yellow('⚠ ' + event.message));
      });
      const result = await runner.rebuildOne(found, { quiet: opts.quiet, extraArgs });
      if (result.success) {
        console.log(chalk.green('✓ 重新编译成功') + chalk.dim(` (${formatDuration(result.durationMs)})`));
        process.exit(0);
      } else {
        if (opts.quiet) {
          if (result.stdout) process.stdout.write(result.stdout);
          if (result.stderr) process.stderr.write(result.stderr);
        }
        printErrorSummary(result);
        process.exit(1);
      }
    }

    if (availableProjects.length === 0) {
      console.error(chalk.yellow('未找到工程（确认当前目录是 workspace 根目录，且至少存在 base Makefile 或工程子目录同时包含 .project 和 Makefile）'));
      process.exit(1);
    }

    runner.ensureMakefile();
    const selected = await selectProjects(availableProjects, '重新编译');

    let failedCount = 0;
    runner.on('progress', (event: BuildProgressEvent) => {
      if (event.type === 'stdout-line') process.stdout.write(event.line + '\n');
      else if (event.type === 'stderr-line') process.stderr.write(event.line + '\n');
      else if (event.type === 'warning') console.log(chalk.yellow('⚠ ' + event.message));
    });

    for (const item of selected) {
      console.log(chalk.cyan(`重新编译 ${item.name}...`));
      const result = await runner.rebuildOne(item, { extraArgs });
      if (result.success) {
        console.log(chalk.green('✓ 重新编译成功') + chalk.dim(` (${formatDuration(result.durationMs)})`));
      } else {
        printErrorSummary(result);
        failedCount++;
      }
    }
    process.exit(failedCount);
  });
