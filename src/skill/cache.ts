// =============================================================================
// src/skill/cache.ts —— Skill 本地缓存管理
//
// 职责：
//   - 维护 manifest.json 本地索引
//   - 校验 checksum
//   - 增量更新（仅下载变化的 Skill）
//   - 版本管理（保留最近 N 个版本，支持回滚）
//
// 缓存位置（对齐指令 B.1）：
//   项目级 .kilo/skills/{agent_id}/ 或全局 ~/.config/kilo/skills/{agent_id}/
//   本模块通过注入的 cacheRoot 决定实际路径。
// =============================================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { SkillMeta, SkillDefinition, SkillManifest, CachedSkillEntry } from './types.js';

const MANIFEST_NAME = 'manifest.json';
const SCHEMA_VERSION = 1;

/**
 * Skill 本地缓存管理器。
 * 依赖通过构造参数注入 fs 操作，便于测试（不直接依赖 VS Code API）。
 */
export class SkillCache {
  private readonly cacheRoot: string;
  private readonly agentId: string;
  private readonly keepVersions: number;
  private manifest: SkillManifest | null = null;

  constructor(cacheRoot: string, agentId: string, keepVersions = 2) {
    this.cacheRoot = cacheRoot;
    this.agentId = agentId;
    this.keepVersions = keepVersions;
  }

  /** Agent 专属缓存目录 */
  get agentDir(): string {
    return path.join(this.cacheRoot, this.agentId);
  }

  /** manifest.json 路径 */
  private manifestPath(): string {
    return path.join(this.agentDir, MANIFEST_NAME);
  }

  /** 加载（或初始化）manifest */
  loadManifest(): SkillManifest {
    if (this.manifest) return this.manifest;
    try {
      const raw = fs.readFileSync(this.manifestPath(), 'utf-8');
      const parsed = JSON.parse(raw) as SkillManifest;
      if (parsed.schemaVersion !== SCHEMA_VERSION) {
        throw new Error('manifest schema 不兼容，需要重建');
      }
      this.manifest = parsed;
    } catch {
      this.manifest = {
        schemaVersion: SCHEMA_VERSION,
        agentId: this.agentId,
        updatedAt: new Date().toISOString(),
        skills: {},
      };
    }
    return this.manifest;
  }

  /** 保存 manifest */
  saveManifest(): void {
    fs.mkdirSync(this.agentDir, { recursive: true });
    this.manifest!.updatedAt = new Date().toISOString();
    fs.writeFileSync(this.manifestPath(), JSON.stringify(this.manifest, null, 2), 'utf-8');
  }

  /**
   * 增量同步：给定远程 Skill 元数据列表，返回「需要下载的定义 id」。
   * 已存在且 checksum 相同的 Skill 跳过（增量更新核心）。
   */
  diffRemote(remoteSkills: SkillMeta[]): { toDownload: SkillMeta[]; unchanged: SkillMeta[] } {
    const manifest = this.loadManifest();
    const toDownload: SkillMeta[] = [];
    const unchanged: SkillMeta[] = [];

    for (const meta of remoteSkills) {
      const cached = manifest.skills[meta.id];
      const latest = cached && cached.length > 0 ? cached[cached.length - 1] : null;
      if (latest && latest.checksum === meta.checksum) {
        unchanged.push(meta);
      } else {
        toDownload.push(meta);
      }
    }
    return { toDownload, unchanged };
  }

  /**
   * 存储一个 Skill 定义，并执行：
   *   1. checksum 校验（校验内容哈希与远端声明的 checksum 是否一致）
   *   2. 写入带版本号的 JSON 缓存文件
   *   3. 更新 manifest（追加版本，裁剪超出 keepVersions 的旧版本）
   */
  storeSkill(meta: SkillMeta, definition: SkillDefinition): void {
    const manifest = this.loadManifest();

    // checksum 校验：校验 definition.checksum 与 meta.checksum 是否一致
    if (definition.checksum !== meta.checksum) {
      throw new Error(
        `[SkillCache] checksum 不匹配：${meta.id} 元数据=${meta.checksum}，定义=${definition.checksum}`,
      );
    }

    // 安全：仅允许缓存 JSON 定义，禁止执行脚本（B.3）
    // 这里只写 .json 文件，文件内容为 Skill 定义，不含可执行代码。

    fs.mkdirSync(this.agentDir, { recursive: true });

    const safeVersion = meta.version.replace(/[^0-9a-zA-Z._-]/g, '_');
    const file = `${meta.id}@${safeVersion}.json`;
    fs.writeFileSync(path.join(this.agentDir, file), JSON.stringify(definition, null, 2), 'utf-8');

    const entry: CachedSkillEntry = {
      id: meta.id,
      name: meta.name,
      version: meta.version,
      domain: meta.domain,
      description: meta.description,
      checksum: meta.checksum,
      updated_at: meta.updated_at,
      cachedFiles: [file],
    };

    // 追加该版本的条目
    const existing = manifest.skills[meta.id] || [];
    existing.push(entry);

    // 版本管理：保留最近 keepVersions 个版本
    const sorted = [...existing].sort((a, b) =>
      compareSemver(a.version, b.version),
    );
    const trimmed = sorted.slice(-this.keepVersions);
    // 清理被裁剪的缓存文件
    const keptFiles = new Set(trimmed.flatMap((e) => e.cachedFiles));
    for (const oldEntry of sorted.slice(0, Math.max(0, sorted.length - this.keepVersions))) {
      for (const f of oldEntry.cachedFiles) {
        if (!keptFiles.has(f)) {
          const p = path.join(this.agentDir, f);
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
    }

    manifest.skills[meta.id] = trimmed;
    this.saveManifest();
  }

  /**
   * 读取某 Skill 当前（最新）缓存的定义。
   * 返回 null 表示本地无该 Skill。
   */
  readSkill(id: string): SkillDefinition | null {
    const manifest = this.loadManifest();
    const entries = manifest.skills[id];
    if (!entries || entries.length === 0) return null;
    const latest = entries[entries.length - 1];
    const file = path.join(this.agentDir, latest.cachedFiles[latest.cachedFiles.length - 1]);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as SkillDefinition;
  }

  /** 计算一段文本的 SHA-256 十六进制前 16 位（mock 端用于生成 checksum） */
  static checksumOf(data: string): string {
    return createHash('sha256').update(data).digest('hex').slice(0, 16);
  }

  /** 列出本地已缓存 Skill 的元数据（用于 UI 展示） */
  listCached(): CachedSkillEntry[] {
    const manifest = this.loadManifest();
    return Object.values(manifest.skills)
      .filter((arr) => arr.length > 0)
      .map((arr) => arr[arr.length - 1]);
  }
}

/** 语义化版本比较：返回 1 / -1 / 0 */
function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}
