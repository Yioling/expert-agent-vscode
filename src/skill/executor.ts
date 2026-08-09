// =============================================================================
// src/skill/executor.ts —— Skill 本地执行引擎
//
// 职责（对齐指令 B.2）：
//   用户从 Skill 目录选择 Skill → 检查本地缓存（过期则重新 get_skill）
//   → 展示 Skill 概览 → 逐步引导执行：
//      每个 step：
//        1. 展示 guidance 引导语
//        2. 根据 action 类型执行端侧动作（navigate/check/input/verify）
//        3. 如 knowledge_query 非空 → 调 MCP chat 获取云端知识/推理
//        4. 等待用户确认后进入下一步
//   → 完成后展示总结
//
// 本模块定义执行引擎的核心逻辑（与 VS Code UI 解耦，便于测试）。
// UI 集成（Progress API、webview、命令面板）在 skillController.ts。
// =============================================================================

import { SkillStep, MCPBridgeClient } from './types.js';
import { SkillCache } from './cache.js';

/** 端侧动作执行器抽象 —— 由 VS Code 层实现（导航/检查/输入/验证） */
export interface SkillActionExecutor {
  navigate(target: string): Promise<void>;
  check(target: string | null): Promise<void>;
  input(step: SkillStep): Promise<string>;
  verify(target: string | null): Promise<void>;
}

/** 执行过程中的回调钩子 */
export interface SkillExecutionHooks {
  onStepStart?: (step: SkillStep) => void;
  onKnowledgeResult?: (query: string, answer: string) => void;
  onConfirm?: (step: SkillStep) => Promise<boolean>;
}

export interface ExecutionContext {
  agentId: string;
  projectId: string;
}

/**
 * Skill 执行引擎：驱动逐步引导流程。
 */
export class SkillExecutor {
  constructor(
    private readonly bridge: MCPBridgeClient,
    private readonly cache: SkillCache,
    private readonly actionExecutor: SkillActionExecutor,
  ) {}

  /**
   * 执行一个 Skill。
   * @param skillId 要执行的 Skill id
   * @param ctx 当前 Agent / 项目上下文（用于 knowledge_query 调 chat）
   * @param hooks 执行回调
   * @returns 执行结果摘要
   */
  async execute(skillId: string, ctx: ExecutionContext, hooks: SkillExecutionHooks = {}): Promise<string[]> {
    // 1. 检查本地缓存，如缺失则提示（此处缺失时应由调用方先 sync）
    let definition = this.cache.readSkill(skillId);
    if (!definition) {
      throw new Error(`本地无 ${skillId} 缓存，请先执行 Skill 同步。`);
    }

    const summary: string[] = [];
    summary.push(`开始执行 Skill「${definition.name} v${definition.version}」，共 ${definition.definition.steps.length} 步`);

    for (const step of definition.definition.steps) {
      hooks.onStepStart?.(step);

      // 1) 展示 guidance 引导语
      summary.push(`\n[Step ${step.step_number}] ${step.title}\n  ${step.guidance}`);

      // 2) 按 action 类型执行端侧动作
      switch (step.action) {
        case 'navigate':
          await this.actionExecutor.navigate(step.target || '');
          summary.push(`  → 已导航到 ${step.target}`);
          break;
        case 'check':
          await this.actionExecutor.check(step.target);
          summary.push(`  → 请检查 ${step.target || '当前配置'}`);
          break;
        case 'input':
          await this.actionExecutor.input(step);
          break;
        case 'verify':
          await this.actionExecutor.verify(step.target);
          summary.push(`  → 请按上述方法验证`);
          break;
      }

      // 3) 如 knowledge_query 非空 → 调 MCP chat 获取云端知识
      if (step.knowledge_query) {
        const chatResult = await this.bridge.callTool('chat', {
          question: step.knowledge_query,
          context: {
            agent_id: ctx.agentId,
            project_id: ctx.projectId,
          },
        });
        const answer = this.extractChatText(chatResult);
        hooks.onKnowledgeResult?.(step.knowledge_query, answer);
        summary.push(`  【云端知识】${step.knowledge_query}\n    ${answer.split('\n').join('\n    ')}`);
      }

      // 4) 等待用户确认后进入下一步
      const proceed = hooks.onConfirm ? await hooks.onConfirm(step) : true;
      if (!proceed) {
        summary.push('\n用户中止执行。');
        return summary;
      }
    }

    summary.push('\n🎉 Skill 执行完成！');
    return summary;
  }

  private extractChatText(result: { content: { type: string; text: string }[] }): string {
    const texts = result.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text);
    // 第二块通常是 sources JSON，忽略；取第一块纯文本回答
    return texts[0] || '';
  }
}
