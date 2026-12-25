/**
 * sf-core 公共出口。零宿主依赖（REQ-015）：不 import 任何 DSH/UI 包。
 */
export * from './types.js';
export * from './errors.js';
export * from './events.js';
export * from './state-machines.js';
export * from './gate.js';
export * from './budget.js';
export * from './storage-interface.js';
export * from './stage-executor.js';
export * from './engine.js';