# dsh-plugin-softwarefactory（软件工厂 SF）

对话驱动的五阶段软件研制流水线（waterfall-5：需求→设计→代码→测试→验收）的 DeepSeek Harness 插件 bundle。

- 核心引擎零宿主依赖（REQ-015）：`src/core`、`src/templates`、`src/storage`、`src/domain`、`src/executors` 不 import 任何 DSH/UI 包；`src/adapters/dsh` 是唯一适配层。
- 机器门禁为主准出（REQ-002）；真实执行优先、五态诚实标记（REQ-003/REQ-013）；体验即评审（REQ-004）；隔离工作区（REQ-011）。
- 过程数据（项目状态/审计/产物）落工作区文件（`sf.json`、`process/`、`artifacts/` 等），会话仅作对话输入——跨会话续作（SC-008）。

## 构建与测试

```sh
npm install        # devDependencies：typescript、vitest、@types/node
npm run build      # tsc → dist/ + 模板数据拷贝
npm test           # vitest 单测
npm run check      # S03 准出自检（依赖扫描 RC-009 + 模型注册校验 + 检查单覆盖）
```

## 安装（DSH）

本地目录安装：**Plugins → Add plugin** 选择本目录（或 `plugin_manager install_bundle` 传本目录绝对路径）。安装前需 `npm install && npm run build`（dist/ 为构建产物，不入库）。

项目根（SF 工程数据目录）解析顺序：插件行 config `projectRoot` → 环境变量 `SF_PROJECT_ROOT` → 自会话 cwd 向上查找 `sf.json`。

## 文档

- 功能、用法与限制：`docs/DETAIL.md`
- 设计依据：软件设计大纲 V0.3（工作区 `docs/软件设计大纲.md`，不入库）与设计说明 WI-001 v1.0（冻结）。

## 许可

MIT（LICENSE）。