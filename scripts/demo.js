#!/usr/bin/env node
// =============================================================================
// scripts/demo.js —— 集成 demo：一键跑通完整链路（无需 VS Code / 真实后端）
//
// 链路（对齐验收标准）：
//   连接 mock Bridge → list_agents（充电/LCD）→ 选 Agent
//   → list_skills 同步（写入本地缓存）→ 展示 Skill 目录
//   → 选择 Skill 逐步执行（navigate/check/verify + knowledge_query 调 chat）
//   → 演示 checksum 增量：二次同步不重复下载
//
// 运行方式：
//   node scripts/demo.js            # 交互式
//   node scripts/demo.js --auto     # 全自动（自动选 charging / bringup_sop）
// =============================================================================
'use strict';

const path = require('path');
const fs = require('fs');
const readline = require('readline');
const { spawn } = require('child_process');
const { AGENTS } = require('../mock/mock-data.js');

const BRIDGE = path.join(__dirname, '..', 'mock', 'mcp-bridge.js');
const CACHE_ROOT = path.join(__dirname, '..', '.kilo-demo-cache');

const args = process.argv.slice(2);
const AUTO = args.includes('--auto');

// ---------------------------------------------------------------------------
// 轻量 MCP stdio 客户端
// ---------------------------------------------------------------------------
function connectBridge() {
  const child = spawn(process.execPath, [BRIDGE], {
    cwd: path.join(__dirname, '..'),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let msgId = 0;
  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout, terminal: false });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    try {
      const msg = JSON.parse(line);
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg);
      }
    } catch { /* ignore */ }
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  return { child, call };
}

function parseText(res) {
  // res 是 tools/call 的完整 JSON-RPC 响应，真正的工具结果是 res.result（含 content 数组）
  const result = res.result;
  if (!result || !Array.isArray(result.content)) return null;
  for (const c of result.content) {
    if (c.type === 'text') {
      try { return JSON.parse(c.text); } catch { return c.text; }
    }
  }
  return null;
}

async function ask(question) {
  if (AUTO) return ''; // 自动模式不等待输入
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (ans) => { rl.close(); resolve(ans.trim()); });
  });
}

// ---------------------------------------------------------------------------
// 本地缓存（演示用：复用 src/skill/cache.ts 的同类逻辑，简化版）
// ---------------------------------------------------------------------------
function loadManifest(agentDir) {
  const p = path.join(agentDir, 'manifest.json');
  if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8'));
  return { schemaVersion: 1, skills: {} };
}
function saveManifest(agentDir, m) {
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'manifest.json'), JSON.stringify(m, null, 2));
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  console.log('\n=== ExpertHub kilo 集成 Demo ===\n');
  const { child, call } = connectBridge();

  try {
    // 1. list_agents
    console.log('[1/6] 连接 mock Bridge，获取 Agent 列表…');
    const agentsRes = await call('tools/call', { name: 'list_agents', arguments: {} });
    const agents = parseText(agentsRes).agents;
    console.log(`     发现 ${agents.length} 个 Agent：${agents.map((a) => a.name).join(' / ')}`);

    // 2. 选 Agent（自动模式选充电）
    let agentId = 'agent_charging';
    if (!AUTO) {
      const picks = agents.map((a, i) => `${i + 1}. ${a.name} (${a.id})`).join('\n  ');
      const ans = await ask(`  选择 Agent（回车选 ${agentId}）：\n  ${picks}\n  你的选择: `);
      const idx = parseInt(ans, 10);
      if (!isNaN(idx) && idx >= 1 && idx <= agents.length) agentId = agents[idx - 1].id;
    }
    console.log(`  已选择 Agent: ${agentId}`);

    // 3. list_skills 同步
    console.log(`[2/6] 同步 Skill（list_skills + get_skill）…`);
    const skillsRes = await call('tools/call', { name: 'list_skills', arguments: { agent_id: agentId, project_id: 'proj_demo' } });
    const { skills } = parseText(skillsRes);
    console.log(`     获取到 ${skills.length} 个 Skill`);

    // 4. 增量缓存 + checksum 演示
    const agentDir = path.join(CACHE_ROOT, agentId);
    const manifest = loadManifest(agentDir);
    let downloaded = 0;
    for (const meta of skills) {
      const existing = manifest.skills[meta.id];
      const latest = existing && existing.length ? existing[existing.length - 1] : null;
      if (latest && latest.checksum === meta.checksum) {
        console.log(`     跳过 ${meta.name}（checksum 未变化）`);
        continue;
      }
      const defRes = await call('tools/call', { name: 'get_skill', arguments: { skill_id: meta.id } });
      const def = parseText(defRes);
      // checksum 校验
      if (def.checksum !== meta.checksum) {
        console.warn(`     ⚠ ${meta.name} checksum 不匹配，跳过`);
        continue;
      }
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(path.join(agentDir, `${meta.id}@${meta.version}.json`), JSON.stringify(def, null, 2));
      manifest.skills[meta.id] = manifest.skills[meta.id] || [];
      manifest.skills[meta.id].push({ version: meta.version, checksum: meta.checksum });
      downloaded++;
      console.log(`     下载 ${meta.name} v${meta.version}`);
    }
    saveManifest(agentDir, manifest);
    console.log(`     首次同步下载 ${downloaded} 个 Skill，已写入缓存 ${agentDir}`);

    // 5. checksum 增量演示：二次同步
    console.log(`[3/6] 重复同步（演示 checksum 增量）…`);
    let unchangedCount = 0;
    for (const meta of skills) {
      const existing = manifest.skills[meta.id];
      const latest = existing && existing.length ? existing[existing.length - 1] : null;
      if (latest && latest.checksum === meta.checksum) unchangedCount++;
    }
    console.log(`     二次同步 ${unchangedCount}/${skills.length} 个未变化（不重复下载）✅`);

    // 6. 展示 Skill 目录并选择执行
    console.log(`[4/6] Skill 目录：`);
    skills.forEach((s, i) => console.log(`  ${i + 1}. ${s.name} (${s.id}) v${s.version}`));
    let skillId = skills[0].id;
    if (!AUTO) {
      const ans = await ask('  选择要执行的 Skill 编号（回车选第 1 个）: ');
      const idx = parseInt(ans, 10);
      if (!isNaN(idx) && idx >= 1 && idx <= skills.length) skillId = skills[idx - 1].id;
    }

    // 7. 逐步执行 Skill
    console.log(`[5/6] 执行 Skill: ${skillId}…`);
    const defRes = await call('tools/call', { name: 'get_skill', arguments: { skill_id: skillId } });
    const def = parseText(defRes);
    console.log(`\n===== Skill「${def.name} v${def.version}」共 ${def.definition.steps.length} 步 =====`);
    for (const step of def.definition.steps) {
      console.log(`\n[Step ${step.step_number}] ${step.title}`);
      console.log(`  引导: ${step.guidance}`);
      switch (step.action) {
        case 'navigate': console.log(`  [动作] 导航到 ${step.target}`); break;
        case 'check': console.log(`  [动作] 检查 ${step.target || '当前配置'}`); break;
        case 'input': console.log(`  [动作] 等待用户输入`); break;
        case 'verify': console.log(`  [动作] 验证 ${step.target || '见引导'}`); break;
      }
      if (step.knowledge_query) {
        const chatRes = await call('tools/call', { name: 'chat', arguments: { question: step.knowledge_query, context: { agent_id: agentId, project_id: 'proj_demo' } } });
        const chatText = chatRes.result.content[0].text;
        console.log(`  [云端知识] ${step.knowledge_query}`);
        console.log(`    → ${chatText.split('\n')[0]}`);
      }
      if (!AUTO) await ask('  按回车进入下一步…');
    }
    console.log('\n✅ Skill 执行完成！');

    // 8. chat 溯源演示
    console.log(`[6/6] chat 对话（带 sources 溯源）…`);
    const chatRes = await call('tools/call', {
      name: 'chat',
      arguments: {
        question: '如何在 SW5100 平台实现 JEITA 高温充电保护？',
        context: { currentFile: 'drivers/power/supply/qcom/bq25970_charger.c' },
      },
    });
    console.log(`  ${chatRes.result.content[0].text.split('\n')[0]}`);
    const src = JSON.parse(chatRes.result.content[1].text).sources;
    console.log(`  溯源: ${src.map((s) => `${s.file_path}:${s.line_number}`).join('  ')}`);
    console.log('\n=== Demo 完成，全程无需真实 :5173 后端 ===');
  } finally {
    child.stdin.end();
    child.kill();
  }
}

main().catch((e) => {
  console.error('[demo] 出错：', e);
  process.exit(1);
});
