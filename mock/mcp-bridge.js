#!/usr/bin/env node
// =============================================================================
// mock/mcp-bridge.js —— Mock 专家 Agent MCP Bridge
//
// 这是【自包含、零第三方依赖】的 MCP stdio Server，模拟专家 Agent 后端
// 的 MCP Bridge（:5173 前的 stdio 桥），实现 4 个工具：
//   list_agents   —— 列出可用领域 Agent（充电 / LCD）
//   chat          —— 对话问答，返回带 sources[] 溯源的回答（F-9）
//   list_skills   —— Skill 同步列表（F-10 / F-18）
//   get_skill     —— 获取指定 Skill 的完整定义
//
// 传输协议：MCP 1.0 JSON-RPC over stdio（使用 newline-delimited JSON）。
// 数据来源：同目录 mock-data.js。
//
// 运行方式：
//   node mock/mcp-bridge.js
//
// 自测方式（手动发 initialize + tools/list + tools/call）：
//   见「六、自测方案」或脚本 scripts/self-test.js
// =============================================================================
'use strict';

const readline = require('readline');
const { AGENTS, SKILLS, SKILL_DEFINITIONS, buildChatAnswer } = require('./mock-data.js');

// 协议版本与服务器信息
const SERVER_INFO = {
  name: 'experthub-mock-bridge',
  version: '0.1.0',
};
const PROTOCOL_VERSION = '2024-11-05';

// ---------------------------------------------------------------------------
// 工具注册表
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    name: 'list_agents',
    description: '列出可用的领域 Agent（充电 / LCD）',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'chat',
    description:
      '对话问答。接收问题、多轮 history 与编辑器上下文，返回带 sources[] 溯源与 actions[] 功能建议的回答（文件路径+行号）。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '用户问题' },
        history: {
          type: 'array',
          description: '多轮对话历史 [{ role: user|assistant, content }]',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string' },
              content: { type: 'string' },
            },
          },
        },
        context: {
          type: 'object',
          description: '端侧注入的编辑器上下文（当前文件/选中代码/光标位置）',
          properties: {
            currentFile: { type: 'string' },
            selectedText: { type: 'string' },
            cursorPosition: { type: 'string' },
          },
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'list_skills',
    description: '获取指定 Agent 的 Skill 同步列表（含 id/name/version/checksum）。',
    inputSchema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: '领域 Agent id，如 agent_charging' },
        project_id: { type: 'string', description: '项目 id' },
      },
      required: ['agent_id'],
    },
  },
  {
    name: 'get_skill',
    description: '获取指定 Skill 的完整定义（步骤、引导语、action、knowledge_query）。',
    inputSchema: {
      type: 'object',
      properties: {
        skill_id: { type: 'string', description: 'Skill 唯一标识，如 charging_bringup_sop' },
      },
      required: ['skill_id'],
    },
  },
];

// ---------------------------------------------------------------------------
// 工具实现
// ---------------------------------------------------------------------------
function handleToolCall(toolName, args) {
  switch (toolName) {
    case 'list_agents':
      return {
        content: [{ type: 'text', text: JSON.stringify({ agents: AGENTS }, null, 2) }],
      };

    case 'chat': {
      const { question = '', context = {}, history = [] } = args || {};
      const { answer, sources, actions } = buildChatAnswer(question, context, history);
      return {
        content: [
          { type: 'text', text: answer },
          { type: 'text', text: JSON.stringify({ sources }, null, 2) },
          { type: 'text', text: JSON.stringify({ actions }, null, 2) },
        ],
      };
    }

    case 'list_skills': {
      const agentId = (args || {}).agent_id;
      const agent = AGENTS.find((a) => a.id === agentId);
      if (!agent) {
        throw new Error(`Unknown agent_id: ${agentId}. 可用: ${AGENTS.map((a) => a.id).join(', ')}`);
      }
      const skills = SKILLS[agent.domain] || [];
      return {
        content: [
          { type: 'text', text: JSON.stringify({ agent_id: agentId, skills }, null, 2) },
        ],
      };
    }

    case 'get_skill': {
      const skillId = (args || {}).skill_id;
      const definition = SKILL_DEFINITIONS[skillId];
      if (!definition) {
        throw new Error(`Unknown skill_id: ${skillId}. 可用: ${Object.keys(SKILL_DEFINITIONS).join(', ')}`);
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(definition, null, 2) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

// ---------------------------------------------------------------------------
// MCP JSON-RPC over stdio 处理器
// ---------------------------------------------------------------------------
const rl = readline.createInterface({ input: process.stdin, terminal: false });

function sendMessage(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    sendError(null, -32700, 'Parse error');
    return;
  }

  const { id, method, params = {} } = msg;

  try {
    switch (method) {
      case 'initialize':
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        });
        break;

      case 'notifications/initialized':
        // 客户端通知，无需响应
        break;

      case 'ping':
        sendMessage({ jsonrpc: '2.0', id, result: {} });
        break;

      case 'tools/list':
        sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        break;

      case 'tools/call': {
        const { name, arguments: toolArgs } = params;
        const result = handleToolCall(name, toolArgs);
        sendMessage({
          jsonrpc: '2.0',
          id,
          result: {
            content: result.content,
            isError: false,
          },
        });
        break;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    sendError(id, -32603, err.message || String(err));
  }
});

// 友好启动提示（仅在本机直接运行时打印到 stderr，避免污染 stdout 协议流）
process.stderr.write('[mock] ExpertHub MCP Bridge 已启动（stdio），等待 MCP 客户端连接…\n');
