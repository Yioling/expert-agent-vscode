// =============================================================================
// src/skill/types.ts —— Skill 同步客户端类型定义
//
// 对齐指令契约（B.1）：
//   list_skills 响应与 get_skill 响应的字段结构。
// =============================================================================

/** Skill 元数据（list_skills 返回项，对应云端 skill 表字段） */
export interface SkillMeta {
  id: string;
  name: string;
  version: string; // 语义化版本，如 "1.2.0"
  domain: string; // 所属领域，如 "charging"
  description: string;
  checksum: string; // SHA-256 校验和
  updated_at: string; // ISO 8601
}

/** list_skills 工具响应 */
export interface ListSkillsResult {
  skills: SkillMeta[];
}

/** Skill 步骤的端侧动作类型（仅允许 4 种，B.3 安全约束） */
export type SkillAction = 'navigate' | 'check' | 'input' | 'verify';

/** Skill 单个步骤 */
export interface SkillStep {
  step_number: number;
  title: string;
  guidance: string; // 给用户看的引导语
  action: SkillAction;
  target: string | null; // 目标文件路径/配置项（可空）
  knowledge_query: string | null; // 需要云端推理时提交给 chat 的查询文本（可空）
}

/** Skill 完整定义（get_skill 返回） */
export interface SkillDefinition {
  id: string;
  name: string;
  version: string;
  definition: {
    steps: SkillStep[];
  };
  checksum: string;
}

/** 本地 manifest.json 的条目 */
export interface CachedSkillEntry {
  id: string;
  name: string;
  version: string;
  domain: string;
  description: string;
  checksum: string;
  updated_at: string;
  // 本地缓存文件相对路径
  cachedFiles: string[];
}

/** 本地 manifest.json */
export interface SkillManifest {
  schemaVersion: 1;
  agentId: string;
  updatedAt: string;
  skills: Record<string, CachedSkillEntry[]>;
}

/** MCP Bridge 调用抽象（可替换为真实 @modelcontextprotocol/sdk Client） */
export interface MCPBridgeClient {
  callTool(name: string, args: unknown): Promise<{ content: { type: string; text: string }[] }>;
}
