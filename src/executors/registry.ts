/**
 * sf-executors-w5 · 执行器注册（§11.3：过程模型数据绑定执行器 id，缺失即快速失败）。
 */
import type { StageExecutor } from '../core/stage-executor.js';
import { S01RequirementsExecutor } from './s01-requirements.js';
import { S02DesignExecutor } from './s02-design.js';
import { S03BuildExecutor } from './s03-build.js';
import { S04TestExecutor } from './s04-test.js';
import { S05AcceptanceExecutor } from './s05-acceptance.js';

export function createWaterfall5Executors(): StageExecutor[] {
  return [
    new S01RequirementsExecutor(),
    new S02DesignExecutor(),
    new S03BuildExecutor(),
    new S04TestExecutor(),
    new S05AcceptanceExecutor(),
  ];
}

/** 执行器注册 id 清单（与 waterfall-5.json 的 executorId 绑定一致）。 */
export function waterfall5ExecutorIds(): string[] {
  return ['w5-s01', 'w5-s02', 'w5-s03', 'w5-s04', 'w5-s05'];
}

export { S01RequirementsExecutor, S02DesignExecutor, S03BuildExecutor, S04TestExecutor, S05AcceptanceExecutor };