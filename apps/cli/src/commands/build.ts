import { Command } from 'commander';
import chalk from 'chalk';
import { BuildRunner } from '@sydev/core/build-runner.js';
import { WorkspaceScanner } from '@sydev/core/workspace-scanner.js';
import type { BuildProgressEvent } from '@sydev/core/build-runner.js';
import { parseExtraArgs, formatDuration, printErrorSummary } from '../helpers/build-helpers.js';

export const buildCommand = new Command('build')
  .description('\u7f16\u8bd1 SylixOS \u5de5\u7a0b')
  .argument('[project]', '\u5de5\u7a0b\u540d\uff08\u7cbe\u786e\u5339\u914d\u76ee\u5f55\u540d\uff09')
  .option('--quiet', '\u9759\u9ed8\u6a21\u5f0f\uff08\u4e0d\u5b9e\u65f6\u900f\u4f20\u6784\u5efa\u8f93\u51fa\uff09')
  .option('--board <boards>', 'BSP \u5de5\u7a0b\u6307\u5b9a\u677f\u5361\uff08\u9017\u53f7\u5206\u9694\uff0c\u5982 lubancat,adp\uff09')
  .allowUnknownOption()
  .addHelpText('after', `
\u793a\u4f8b:
  $ sydev build                  # \u4ea4\u4e92\u5f0f\u9009\u62e9\u5de5\u7a0b\u6216\u6a21\u677f
  $ sydev build libcpu           # \u7f16\u8bd1\u6307\u5b9a\u5de5\u7a0b
  $ sydev build base             # \u7f16\u8bd1 base\uff08make all\uff1bRealEvo 4.x \u4e3a rl-base build\uff09
  $ sydev build init             # \u751f\u6210/\u66f4\u65b0 .sydev/Makefile
  $ sydev build init --default   # \u4ece\u5934\u91cd\u65b0\u751f\u6210 Makefile
  $ sydev build bsprk3568                # BSP \u5de5\u7a0b\uff0c\u4ea4\u4e92\u5f0f\u9009\u62e9\u677f\u5361
  $ sydev build bsprk3568 --board lubancat,adp  # \u6307\u5b9a\u677f\u5361\u7f16\u8bd1
  $ sydev build libcpu -- --parallel=4   # \u900f\u4f20\u7ed9 rl-build / rl-project build
  $ sydev build base -- -j4      # \u900f\u4f20 make \u53c2\u6570\u7ed9 base
`)
  .action(async (projectArg: string | undefined, opts: { quiet?: boolean; board?: string }) => {
    const extraArgs = parseExtraArgs();
    const scanner = new WorkspaceScanner(process.cwd());
    const projects = scanner.scan();
    const runner = new BuildRunner(projects, process.cwd());
    const availableProjects = runner.getProjects();

    // \u6709\u5de5\u7a0b\u540d\u53c2\u6570\uff1a\u5355\u5de5\u7a0b\u7f16\u8bd1
    if (projectArg) {
      runner.ensureMakefile();
      runner.on('progress', (event: BuildProgressEvent) => {
        if (event.type === 'stdout-line') process.stdout.write(event.line + '\n');
        else if (event.type === 'stderr-line') process.stderr.write(event.line + '\n');
        else if (event.type === 'warning') console.log(chalk.yellow('\u26a0 ' + event.message));
      });

      // 先找工程，找不到再找模板
      const found = availableProjects.find((p) => p.name === projectArg);
      const templates = runner.parseUserTemplates();
      const isTemplate = !found && templates.includes(projectArg);

      if (!found && !isTemplate) {
        console.error(chalk.red(`\u672a\u627e\u5230\u5de5\u7a0b\u6216\u6a21\u677f '${projectArg}'\uff0c\u8fd0\u884c sydev build \u67e5\u770b\u53ef\u7528\u5217\u8868`));
        process.exit(1);
      }

      const target = found ?? { name: projectArg, path: process.cwd() };

      // BSP 工程板卡选择
      if (found && runner.isBspProject(found)) {
        await handleBspBoardSelection(runner, found, opts.board);
      }

      const label = isTemplate ? '\u6a21\u677f' : '\u7f16\u8bd1';
      const result = await runner.buildOne(target, { quiet: opts.quiet, extraArgs });
      if (result.success) {
        console.log(chalk.green(`\u2713 ${label}\u6210\u529f`) + chalk.dim(` (${formatDuration(result.durationMs)})`));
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
    // \u65e0\u53c2\u6570\uff1a\u4ea4\u4e92\u5f0f\u9009\u62e9
    if (availableProjects.length === 0) {
      console.error(chalk.yellow('\u672a\u627e\u5230\u5de5\u7a0b\uff08\u786e\u8ba4\u5f53\u524d\u76ee\u5f55\u662f workspace \u6839\u76ee\u5f55\uff0c\u4e14\u81f3\u5c11\u5b58\u5728 base Makefile \u6216\u5de5\u7a0b\u5b50\u76ee\u5f55\u540c\u65f6\u5305\u542b .project \u548c Makefile\uff09'));
      process.exit(1);
    }
    runner.ensureMakefile();
    const templates = runner.parseUserTemplates();
    const { default: inquirer } = await import('../utils/inquirer.js');
    const choices: { name: string; value: unknown }[] = availableProjects.map((p) => ({ name: p.name, value: p }));
    if (templates.length > 0) {
      choices.push(new inquirer.Separator('\u2500\u2500 \u7f16\u8bd1\u6a21\u677f \u2500\u2500') as unknown as { name: string; value: unknown });
      for (const t of templates) {
        choices.push({ name: chalk.cyan(t), value: { name: t, path: '', isTemplate: true } });
      }
    }
    const { selectedItems } = await inquirer.prompt([{
      type: 'checkbox',
      name: 'selectedItems',
      message: '\u9009\u62e9\u8981\u7f16\u8bd1\u7684\u5de5\u7a0b\u6216\u6a21\u677f\uff1a',
      choices,
      validate: (answer: readonly unknown[]) => answer.length > 0 ? true : '\u8bf7\u81f3\u5c11\u9009\u62e9\u4e00\u4e2a',
    }]);
    if (!selectedItems || selectedItems.length === 0) {
      console.log(chalk.dim('\u672a\u9009\u62e9\uff0c\u9000\u51fa\u3002'));
      process.exit(0);
    }
    let failedCount = 0;
    runner.on('progress', (event: BuildProgressEvent) => {
      if (event.type === 'stdout-line') process.stdout.write(event.line + '\n');
      else if (event.type === 'stderr-line') process.stderr.write(event.line + '\n');
      else if (event.type === 'warning') console.log(chalk.yellow('\u26a0 ' + event.message));
    });
    for (const item of selectedItems) {
      if (item.isTemplate) {
        console.log(chalk.cyan(`\u6267\u884c\u6a21\u677f ${item.name}...`));
        const result = await runner.buildOne({ name: item.name, path: process.cwd() }, { extraArgs });
        if (result.success) {
          console.log(chalk.green('\u2713 \u6a21\u677f\u6267\u884c\u6210\u529f') + chalk.dim(` (${formatDuration(result.durationMs)})`));
        } else {
          printErrorSummary(result);
          failedCount++;
        }
      } else {
        // BSP 工程板卡选择
        if (runner.isBspProject(item)) {
          await handleBspBoardSelection(runner, item, opts.board);
        }
        console.log(chalk.cyan(`\u7f16\u8bd1 ${item.name}...`));
        const result = await runner.buildOne(item, { extraArgs });
        if (result.success) {
          console.log(chalk.green('\u2713 \u7f16\u8bd1\u6210\u529f') + chalk.dim(` (${formatDuration(result.durationMs)})`));
        } else {
          printErrorSummary(result);
          failedCount++;
        }
      }
    }
    process.exit(failedCount);
  });

/** BSP 工程板卡选择：交互式或通过 --board 参数 */
async function handleBspBoardSelection(
  runner: BuildRunner,
  project: { name: string; path: string },
  boardArg?: string
): Promise<void> {
  const boards = runner.parseBoardList(project);
  if (boards.length === 0) return;

  let selectedBoards: string[];

  if (boardArg) {
    // 非交互式：--board lubancat,adp
    const requested = boardArg.split(',').map((b) => b.trim()).filter(Boolean);
    const allNames = boards.map((b) => b.name);
    const unknown = requested.filter((b) => !allNames.includes(b));
    if (unknown.length > 0) {
      console.error(chalk.red(`未知的板卡: ${unknown.join(', ')}`));
      console.error(chalk.dim(`可用板卡: ${allNames.join(', ')}`));
      process.exit(1);
    }
    selectedBoards = requested;
  } else {
    // 交互式选择
    const { default: inquirer } = await import('../utils/inquirer.js');
    const { selected } = await inquirer.prompt([{
      type: 'checkbox',
      name: 'selected',
      message: `${project.name} - 选择要编译的板卡：`,
      choices: boards.map((b) => ({
        name: b.name,
        value: b.name,
        checked: b.enabled,
      })),
      validate: (answer: readonly unknown[]) => answer.length > 0 ? true : '请至少选择一个板卡',
    }]);

    if (!selected || selected.length === 0) {
      console.log(chalk.dim('未选择板卡，退出。'));
      process.exit(0);
    }
    selectedBoards = selected;
  }

  runner.updateBoardList(project, selectedBoards);
  console.log(chalk.dim(`板卡配置: ${selectedBoards.join(', ')}`));
}

// build init \u5b50\u547d\u4ee4
buildCommand
  .command('init')
  .description('\u751f\u6210/\u66f4\u65b0 .sydev/Makefile\uff08base target \u7528 make\uff0c\u5176\u5b83\u5de5\u7a0b target \u8c03\u7528 rl-build\uff08RealEvo 4.x \u4e3a rl-project build\uff09\uff09')
  .option('--default', '\u4ece\u5934\u91cd\u65b0\u751f\u6210 Makefile\uff08\u8986\u76d6\u7528\u6237\u4fee\u6539\uff09')
  .action(async (opts: { default?: boolean }) => {
    const scanner = new WorkspaceScanner(process.cwd());
    const projects = scanner.scan();
    const runner = new BuildRunner(projects, process.cwd());
    const availableProjects = runner.getProjects();
    if (availableProjects.length === 0) {
      console.error(chalk.yellow('\u672a\u627e\u5230\u5de5\u7a0b\uff08\u786e\u8ba4\u5f53\u524d\u76ee\u5f55\u662f workspace \u6839\u76ee\u5f55\uff0c\u4e14\u81f3\u5c11\u5b58\u5728 base Makefile \u6216\u5de5\u7a0b\u5b50\u76ee\u5f55\u540c\u65f6\u5305\u542b .project \u548c Makefile\uff09'));
      process.exit(1);
    }
    runner.ensureMakefile(opts.default);
    console.log(chalk.green('\u2713 Makefile \u5df2\u751f\u6210: .sydev/Makefile'));
    console.log(chalk.dim(`  \u5305\u542b ${availableProjects.length} \u4e2a\u5de5\u7a0b target\uff0c\u5176\u4e2d base \u4f7f\u7528 make\uff0c\u5176\u4ed6\u5de5\u7a0b\u4f7f\u7528 rl-build`));
  });
