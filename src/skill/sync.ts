// =============================================================================
// src/skill/sync.ts —— Skill 同步客户端
//
// 职责（对齐指令 B.1）：
//   - 通过 MCP Bridge 调用 list_skills / get_skill
//   - 增量更新（diff → 仅下载变化的 Skill）
//   - 校验 checksum
//   - 写入本地缓存（SkillCache）
//
// 触发时机：
//   - 插件首次启动、连接 MCP Bridge 成功后（onActivate）
//   - 用户切换项目/Agent 时（onAgentSwitched）
//
// 注意：本模块不依赖 VS Code API，可独立单测；VS Code 集成在 skillController 中。
// =============================================================================

import { SkillMeta, ListSkillsResult, SkillDefinition, MCPBridgeClient } from './types.js';
import { SkillCache } from './cache.js';

export interface SyncOptions {
  agentId: string;
  projectId: string;
  /** 强制全量刷新（忽略缓存），默认 false */
  force?: boolean;
}

export interface SyncResult {
  agentId: string;
  total: number;
  downloaded: number;
  unchanged: number;
  failed: string[];
}

/**
 * Skill 同步器：从 MCP Bridge 拉取 Skill 并增量缓存到本地。
 */
export class SkillSync {
  constructor(
    private readonly bridge: MCPBridgeClient,
    private readonly cache: SkillCache,
  ) {}

  /**
   * 执行一次同步。
   * 返回本次同步的统计（下载了多少、多少未变化、多少失败）。
   */
  async sync(options: SyncOptions): Promise<SyncResult> {
    const { agentId, projectId, force = false } = options;

    // 1. 调用 list_skills 获取元数据
    const listResult = await this.bridge.callTool('list_skills', { agent_id: agentId, project_id: projectId });
    const payload = this.parseJson<ListSkillsResult>(listResult);
    const remoteSkills: SkillMeta[] = payload.skills || [];

    // 2. 增量 diff
    const { toDownload, unchanged } = force
      ? { toDownload: remoteSkills, unchanged: [] as SkillMeta[] }
      : this.cache.diffRemote(remoteSkills);

    // 3. 对变化的 Skill 调用 get_skill 并校验、缓存
    const failed: string[] = [];
    let downloaded = 0;
    for (const meta of toDownload) {
      try {
        const defResult = await this.bridge.callTool('get_skill', { skill_id: meta.id });
        const def = this.parseJson<SkillDefinition>(defResult);
        this.cache.storeSkill(meta, def);
        downloaded++;
      } catch (err) {
        failed.push(`${meta.id}: ${(err as Error).message}`);
      }
    }

    return {
      agentId,
      total: remoteSkills.length,
      downloaded,
      unchanged: unchanged.length,
      failed,
    };
  }

  private parseJson<T>(result: { content: { type: string; text: string }[] }): T {
    for (const item of result.content) {
      if (item.type === 'text') {
        try {
          return JSON.parse(item.text) as T;
        } catch {
          // 尝试取最后一行为 JSON
          const lines = item.text.trim().split('\n');
          const last = lines[lines.length - 1];
          return JSON.parse(last) as T;
        }
      }
    }
    throw new Error('MCP 返回内容中没有可解析的 text 块');
  }
}
