#!/usr/bin/env node
// =============================================================================
// scripts/self-test.js —— Mock MCP Bridge 自测脚本（无第三方依赖）
//
// 以 MCP 客户端身份，通过子进程 stdio 与本 mock bridge 对话，验证 4 个工具：
//   initialize → tools/list → list_agents → chat → list_skills → get_skill
//
// 运行方式：
//   node scripts/self-test.js
//
// 期望输出：全部步骤打印 SUCCESS，最终显示 "ALL CHECKS PASSED"。
// =============================================================================
'use strict';

const { spawn } = require('child_process');
const path = require('path');

const BRIDGE = path.join(__dirname, '..', 'mock', 'mcp-bridge.js');

let msgId = 0;
const pending = new Map(); // id -> {resolve, label}

const child = spawn(process.execPath, [BRIDGE], {
  cwd: path.join(__dirname, '..'),
  stdio: ['pipe', 'pipe', 'inherit'],
});

function call(method, params, label) {
  return new Promise((resolve) => {
    const id = ++msgId;
    pending.set(id, { resolve, label });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function step(label, ok, detail) {
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${label}${detail ? ' :: ' + detail : ''}`);
}

async function main() {
  // 收集 stdout 响应
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    }
  });

  let allPassed = true;

  // 1. initialize
  const init = await call('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'self-test', version: '0.0.1' },
  }, 'initialize');
  const initOk = !!init.result && init.result.serverInfo.name === 'experthub-mock-bridge';
  step('initialize', initOk, init.result ? init.result.serverInfo.name : JSON.stringify(init));
  allPassed = allPassed && initOk;

  // 2. tools/list
  const list = await call('tools/list', {}, 'tools/list');
  const toolNames = (list.result && list.result.tools || []).map((t) => t.name);
  const expectTools = ['list_agents', 'chat', 'list_skills', 'get_skill'];
  const listOk = expectTools.every((t) => toolNames.includes(t));
  step('tools/list 包含 4 工具', listOk, toolNames.join(','));
  allPassed = allPassed && listOk;

  // 3. list_agents
  const agents = await call('tools/call', {
    name: 'list_agents',
    arguments: {},
  }, 'list_agents');
  const agentsText = agents.result && agents.result.content[0].text || '{}';
  const agentsJson = JSON.parse(agentsText);
  const agentsOk = agentsJson.agents && agentsJson.agents.length === 2;
  step('list_agents 返回 充电/LCD', agentsOk, agentsJson.agents.map((a) => a.name).join('/'));
  allPassed = allPassed && agentsOk;

  // 4. chat（带溯源）
  const chat = await call('tools/call', {
    name: 'chat',
    arguments: {
      question: '如何在 SW5100 平台实现 JEITA 高温充电保护？',
      context: { currentFile: 'drivers/power/supply/qcom/bq25970_charger.c' },
    },
  }, 'chat');
  const chatText = chat.result && chat.result.content[1].text || '{}';
  const sources = JSON.parse(chatText).sources;
  const chatOk = Array.isArray(sources) && sources.some((s) => s.file_path && s.line_number);
  step('chat 返回带 sources[] 溯源', chatOk, sources && sources.length ? `${sources[0].file_path}:${sources[0].line_number}` : 'no sources');
  allPassed = allPassed && chatOk;

  // 5. list_skills
  const skills = await call('tools/call', {
    name: 'list_skills',
    arguments: { agent_id: 'agent_charging', project_id: 'proj_demo' },
  }, 'list_skills');
  const skillsJson = JSON.parse(skills.result.content[0].text);
  const skillsOk = Array.isArray(skillsJson.skills) && skillsJson.skills.length === 6;
  step('list_skills 返回 6 维 Skill', skillsOk, skillsJson.skills.length + ' 个');
  allPassed = allPassed && skillsOk;

  // 6. get_skill
  const skill = await call('tools/call', {
    name: 'get_skill',
    arguments: { skill_id: 'charging_bringup_sop' },
  }, 'get_skill');
  const skillJson = JSON.parse(skill.result.content[0].text);
  const hasSteps = skillJson.definition && Array.isArray(skillJson.definition.steps);
  const actionsOk = hasSteps && skillJson.definition.steps.every((s) =>
    ['navigate', 'check', 'input', 'verify'].includes(s.action));
  step('get_skill 返回含 4 类 action 的步骤', hasSteps && actionsOk, hasSteps ? skillJson.definition.steps.length + ' 步' : 'no steps');
  allPassed = allPassed && hasSteps && actionsOk;

  // 7. 错误处理：未知 skill
  const bad = await call('tools/call', {
    name: 'get_skill',
    arguments: { skill_id: 'not_exist' },
  }, 'get_skill(错误)');
  const badOk = bad.error && bad.error.code === -32603;
  step('未知 skill 返回错误', badOk, bad.error ? bad.error.message : 'no error');
  allPassed = allPassed && badOk;

  child.stdin.end();
  console.log('');
  console.log(allPassed ? 'ALL CHECKS PASSED ✅' : 'SOME CHECKS FAILED ❌');
  process.exit(allPassed ? 0 : 1);
}

main().catch((e) => {
  console.error('[self-test] 出错：', e);
  process.exit(1);
});
