// =============================================================================
// src/extension.ts —— ExpertHub kilo 定制扩展入口（VS Code Extension）
//
// 采用「插件 + 扩展包方式」：不修改 Kilo Code 核心逻辑，本扩展通过
// contributes/commands、views 与 MCP 配置扩展 Kilo Code，使其成为 ExpertHub
// 的专用客户端。
//
// 覆盖的 P0 功能：
//   F-14 用户认证（token 管理）        —— setToken / 从配置或环境变量读取
//   F-15 项目与 Agent 选择/切换         —— selectAgent / selectProject，切换隔离会话
//   F-16 上下文注入                     —— chat 时注入当前文件/选中代码/光标
//   F-17 溯源跳转                       —— 解析 chat 返回 sources[]，注册点击跳转
//   F-10 / F-18 Skill 同步与执行        —— syncSkills / listSkills / runSkill
//   F-9  对话与问答                     —— chat（经 MCP Bridge）
// =============================================================================

import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { StdioMCPClient } from './bridge/client.js';
import { SkillCache } from './skill/cache.js';
import { SkillSync } from './skill/sync.js';
import { SkillExecutor, SkillActionExecutor } from './skill/executor.js';
import { MCPBridgeClient } from './skill/types.js';
import { ChatViewProvider, ViewAgentInfo, ViewSkillInfo } from './chat/chatView.js';

let activeAgentId: string | null = null;
let activeProjectId: string | null = null;
let bridge: StdioMCPClient | null = null;
let bridgePromise: Promise<MCPBridgeClient> | null = null;
let chatView: ChatViewProvider | null = null;

/** 获取当前工作区根目录 */
function workspaceRoot(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
}

/**
 * 解析 node 可执行文件的绝对路径。
 * GUI 启动的 VS Code 扩展宿主环境变量 PATH 可能与 PowerShell 不同，
 * 直接 spawn('node') 可能 ENOENT，因此显式定位 node.exe（F5 调试常见坑）。
 */
function resolveNode(): string {
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  if (process.env.NODE_EXE) return process.env.NODE_EXE;
  const pathDirs = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    try {
      const p = path.join(dir, exe);
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  const candidates = [
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'nodejs', 'node.exe') : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'nodejs', 'node.exe') : '',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch { /* ignore */ }
  }
  return 'node';
}

/** 构建 MCP 客户端配置 */
function buildBridgeConfig(): { command: string[]; cwd: string; environment: Record<string, string> } {
  const cfg = vscode.workspace.getConfiguration('experthub');
  const cmd = cfg.get<string[]>('mockBridgeCommand') ?? ['node', './mock/mcp-bridge.js'];
  const [exe, ...args] = cmd;
  // 将 'node' 解析为绝对路径，避免扩展宿主 PATH 不含 node 导致 spawn 失败
  const resolvedExe = exe === 'node' || exe === 'node.exe' ? resolveNode() : exe;
  const cwd = workspaceRoot();
  // 将相对脚本路径解析为绝对路径，避免 cwd 异常时找不到脚本
  const absArgs = args.map((a) => (a.startsWith('./') || a.startsWith('../') ? path.resolve(cwd, a) : a));
  if (absArgs[0] && !fs.existsSync(absArgs[0])) {
    // 回退：从扩展自身目录定位 mock 脚本（兼容未打开工作区的情况）
    const alt = path.resolve(__dirname, '..', 'mock', path.basename(absArgs[0]));
    if (fs.existsSync(alt)) absArgs[0] = alt;
  }
  const token = cfg.get<string>('token') ?? process.env.EXPERTHUB_TOKEN ?? '';
  return {
    command: [resolvedExe, ...absArgs],
    cwd,
    environment: { API_KEY: token },
  };
}

/** 连接 MCP Bridge（如已连接则复用；失败后恢复，允许下次重试） */
async function getBridge(): Promise<MCPBridgeClient> {
  if (bridge) return bridge;
  if (!bridgePromise) {
    bridgePromise = (async () => {
      const b = new StdioMCPClient(buildBridgeConfig());
      await b.connect();
      bridge = b;
      return b;
    })().finally(() => {
      bridgePromise = null;
    });
  }
  return bridgePromise;
}

/** 构建 Skill 本地缓存（绑定 Agent；不依赖 MCP 连接，可离线读取） */
function buildSkillCache(agentId: string): SkillCache {
  const cfg = vscode.workspace.getConfiguration('experthub');
  const cacheDirRel = cfg.get<string>('skillsCacheDir') ?? '.kilo/skills';
  const cacheDir = path.isAbsolute(cacheDirRel)
    ? cacheDirRel
    : path.join(workspaceRoot(), cacheDirRel);
  const keepVersions = cfg.get<number>('keepSkillVersions') ?? 2;
  return new SkillCache(cacheDir, agentId, keepVersions);
}

/** 获取 Skill 组件（懒加载，绑定当前 Agent）。sync 依赖 bridge，由调用方确保已连接 */
function getSkillComponents(
  agentId: string,
  bridgeClient: MCPBridgeClient,
): { cache: SkillCache; sync: SkillSync; executor: SkillExecutor } {
  const cache = buildSkillCache(agentId);
  const actionExecutor: SkillActionExecutor = {
    navigate: async (target) => {
      if (target) {
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      }
    },
    check: async (target) => {
      await vscode.window.showInformationMessage(`请检查：${target || '当前配置'}`);
    },
    input: async (step) => {
      const val = await vscode.window.showInputBox({ prompt: step.guidance });
      return val ?? '';
    },
    verify: async (target) => {
      await vscode.window.showInformationMessage(`请验证：${target || '验证方法见引导语'}`);
    },
  };
  const syncObj = new SkillSync(bridgeClient, cache);
  return { cache, sync: syncObj, executor: new SkillExecutor(bridgeClient, cache, actionExecutor) };
}

// ---------------------------------------------------------------------------
// 对话视图底部面板的数据提供（品字形布局：下方 Agent / Skill 两栏）
// ---------------------------------------------------------------------------

/** 获取 Agent 列表（供对话视图底部 Agent 面板；失败时返回空列表） */
async function getAgents(): Promise<ViewAgentInfo[]> {
  try {
    const b = await getBridge();
    const res = await b.callTool('list_agents', {});
    const data = JSON.parse(res.content[0].text);
    return (data.agents || []).map((a: any) => ({
      id: a.id,
      name: a.name,
      domain: a.domain,
      description: a.description,
    }));
  } catch {
    return [];
  }
}

/** 获取当前 Agent 的本地 Skill 缓存（供对话视图底部 Skill 面板） */
function getSkillList(): ViewSkillInfo[] {
  if (!activeAgentId) return [];
  try {
    return buildSkillCache(activeAgentId).listCached().map((s) => ({
      id: s.id,
      name: s.name,
      version: s.version,
      domain: s.domain,
      description: s.description,
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 命令实现
// ---------------------------------------------------------------------------

async function selectAgent(agentId?: string) {
  try {
    const b = await getBridge();
    const res = await b.callTool('list_agents', {});
    const text = res.content[0].text;
    const data = JSON.parse(text);
    const agents = data.agents;
    interface AgentPick extends vscode.QuickPickItem {
      id: string;
    }
    const picks: AgentPick[] = agents.map((a: any) => ({
      label: a.name,
      description: a.domain,
      detail: a.description,
      id: a.id,
    }));
    let sel: AgentPick | undefined;
    if (agentId) {
      sel = picks.find((p) => p.id === agentId);
      if (!sel) {
        throw new Error(`未知 Agent id: ${agentId}`);
      }
    } else {
      sel = await vscode.window.showQuickPick<AgentPick>(picks, { placeHolder: '选择领域 Agent' });
    }
    if (!sel) return;
    activeAgentId = sel.id;
    activeProjectId = 'proj_default';
    // 切换 Agent：清空会话上下文并重新同步 Skill（F-15 隔离）
    await syncSkills();
    vscode.window.showInformationMessage(`已选择 Agent：${sel.label}，并同步 Skill。`);
    chatView?.refresh();
  } catch (err: any) {
    // 断开并重置，避免复用半连接 bridge 导致后续错误信息混乱
    bridge?.disconnect();
    bridge = null;
    vscode.window.showErrorMessage(`MCP Bridge 调用失败：${err?.message ?? err}`);
  }
}

async function selectProject() {
  const project = await vscode.window.showInputBox({
    prompt: '输入项目 id（或从配置选择）',
    value: activeProjectId ?? 'proj_default',
  });
  if (!project) return;
  activeProjectId = project;
  // 切换项目：隔离会话上下文，重新同步
  if (activeAgentId) {
    await syncSkills();
  }
}

async function syncSkills() {
  if (!activeAgentId) {
    await selectAgent();
    return;
  }
  if (!bridge) await getBridge();
  const comps = getSkillComponents(activeAgentId, bridge!);
  const result = await comps.sync.sync({
    agentId: activeAgentId,
    projectId: activeProjectId ?? 'proj_default',
  });
  const msg = `同步完成：共 ${result.total} 个，下载 ${result.downloaded}，未变 ${result.unchanged}，失败 ${result.failed.length}`;
  if (result.failed.length) {
    vscode.window.showWarningMessage(msg + '\n' + result.failed.join('; '));
  } else {
    vscode.window.showInformationMessage(msg);
  }
  // 同步完成后刷新对话视图底部 Skill 面板
  chatView?.refresh();
}

async function listSkills() {
  if (!activeAgentId) {
    await selectAgent();
    return;
  }
  if (!bridge) await getBridge();
  const comps = getSkillComponents(activeAgentId, bridge!);
  const cached = comps.cache.listCached();
  interface SkillPick extends vscode.QuickPickItem {
    id: string;
  }
  const picks: SkillPick[] = cached.map((s) => ({
    label: s.name,
    description: `v${s.version} · ${s.domain}`,
    detail: s.description,
    id: s.id,
  }));
  const sel = await vscode.window.showQuickPick<SkillPick>(picks, { placeHolder: '选择要执行的 Skill' });
  if (sel) await runSkillById(sel.id);
}

async function runSkill() {
  await listSkills();
}

async function runSkillById(skillId: string): Promise<string[]> {
  if (!bridge) await getBridge();
  const comps = getSkillComponents(activeAgentId!, bridge!);
  const lines = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `执行 Skill...` },
    async (progress) => {
      const result = await comps.executor.execute(
        skillId,
        { agentId: activeAgentId!, projectId: activeProjectId ?? 'proj_default' },
        {
          onStepStart: (step) => {
            progress.report({ message: `Step ${step.step_number}: ${step.title}` });
          },
          onConfirm: async () => {
            const ok = await vscode.window.showInformationMessage(
              '下一步确认',
              { modal: false },
              '继续',
              '中止',
            );
            return ok === '继续';
          },
        },
      );
      return result;
    },
  );
  const panel = vscode.window.createWebviewPanel(
    'experthub.skillResult',
    'Skill 执行结果',
    vscode.ViewColumn.Beside,
    {},
  );
  panel.webview.html = renderSkillResult(lines);
  return lines;
}

/** F-17 溯源跳转：打开文件并定位到行号 */
async function openSource(file: string, line: number): Promise<void> {
  try {
    const root = workspaceRoot();
    const target = file.startsWith('/') || /^[a-zA-Z]:/.test(file)
      ? file
      : path.resolve(root, file);
    const doc = await vscode.workspace.openTextDocument(target);
    const editor = await vscode.window.showTextDocument(doc);
    if (line > 0) {
      const pos = new vscode.Position(line - 1, 0);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      editor.selection = new vscode.Selection(pos, pos);
    }
  } catch (err: any) {
    vscode.window.showWarningMessage(`无法打开 ${file}:${line}：${err?.message ?? err}`);
  }
}

/** 打开聊天视图（F-9 对话入口） */
async function openChat() {
  if (!activeAgentId) {
    await selectAgent();
  }
  await vscode.commands.executeCommand('experthub.chatView.focus');
  chatView?.refresh();
}

/** F-17 溯源跳转：注册链接提供器，使 sources 中的 file_path:line_number 可点击 */
function registerSourceLinkProvider(context: vscode.ExtensionContext) {
  const provider = vscode.languages.registerDocumentLinkProvider(
    { scheme: 'file', language: '*' },
    {
      provideDocumentLinks(doc) {
        const links: vscode.DocumentLink[] = [];
        const text = doc.getText();
        const regex = /([^\s]+?):(\d+)/g;
        let m;
        while ((m = regex.exec(text))) {
          const range = new vscode.Range(doc.positionAt(m.index), doc.positionAt(m.index + m[0].length));
          const uri = vscode.Uri.file(m[1]);
          const link = new vscode.DocumentLink(range, uri);
          link.tooltip = `打开 ${m[1]}:${m[2]}`;
          links.push(link);
        }
        return links;
      },
    },
  );
  context.subscriptions.push(provider);
}

async function setToken() {
  const token = await vscode.window.showInputBox({
    prompt: '输入 ExpertHub 访问令牌（F-14）',
    password: true,
    ignoreFocusOut: true,
  });
  if (token === undefined) return;
  await vscode.workspace.getConfiguration('experthub').update('token', token, vscode.ConfigurationTarget.Global);
  // 若已连接，断开重连以注入新 token
  if (bridge) {
    bridge.disconnect();
    bridge = null;
  }
  vscode.window.showInformationMessage('令牌已保存。');
}

// ---------------------------------------------------------------------------
// 渲染辅助
// ---------------------------------------------------------------------------

function renderSkillResult(lines: string[]): string {
  return `<!DOCTYPE html><html><body>
    <h3>Skill 执行结果</h3>
    <pre>${escapeHtml(lines.join('\n'))}</pre>
  </body></html>`;
}

function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ---------------------------------------------------------------------------
// 激活与注销
// ---------------------------------------------------------------------------

export function activate(context: vscode.ExtensionContext) {
  // 对话视图（F-9 多轮对话）：依赖注入宿主能力
  chatView = new ChatViewProvider({
    getBridge,
    getActiveAgentId: () => activeAgentId,
    getActiveProjectId: () => activeProjectId,
    selectAgent,
    runSkillById,
    openSource,
    getAgents,
    getSkillList,
    syncSkills: () => syncSkills(),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chatView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  // 注册命令
  context.subscriptions.push(
    vscode.commands.registerCommand('experthub.selectAgent', () => selectAgent()),
    vscode.commands.registerCommand('experthub.selectProject', selectProject),
    vscode.commands.registerCommand('experthub.listSkills', listSkills),
    vscode.commands.registerCommand('experthub.runSkill', runSkill),
    vscode.commands.registerCommand('experthub.setToken', setToken),
    vscode.commands.registerCommand('experthub.chat', openChat),
    vscode.commands.registerCommand('experthub.openChat', openChat),
    vscode.commands.registerCommand('experthub.syncSkills', syncSkills),
  );

  // 溯源跳转链接提供器
  registerSourceLinkProvider(context);

  // 注：Agents / Skills 已内嵌到对话视图底部（品字形布局），
  // 不再注册独立侧边栏树视图。

  // F-10/F-18：插件首次启动时自动同步 Skill
  vscode.commands.executeCommand('experthub.selectAgent').then(
    () => {},
    () => {},
  );

  vscode.window.showInformationMessage('ExpertHub 扩展已激活。请先选择领域 Agent。');
}

export function deactivate() {
  bridge?.disconnect();
  bridge = null;
}
