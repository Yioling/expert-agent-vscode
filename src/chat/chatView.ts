// =============================================================================
// src/chat/chatView.ts —— ExpertHub 对话视图（Chat WebviewView）
//
// 对应 PRD F-9「对话与问答」（P0）：
//   - 多轮自由对话：用户提问，Agent 自动适配领域问答/代码定位/跨领域指导/调试辅助
//   - 功能选择入口：Agent 返回 actions[] 建议，渲染为可点击按钮（选择 Agent / 运行 Skill / 打开目录）
//   - F-16 上下文注入：发送时自动携带当前文件/选中代码/光标位置
//   - F-17 溯源跳转：sources 中的 file_path:line_number 可点击打开对应位置
// =============================================================================

import * as vscode from 'vscode';
import { MCPBridgeClient } from '../skill/types.js';

/** 多轮对话历史条目（传给 mock / 云端 Agent 的 chat 工具） */
export interface ChatHistoryEntry {
  role: 'user' | 'assistant';
  content: string;
}

/** 溯源条目（文件路径 + 行号，可跳转） */
export interface ChatSource {
  file_path: string;
  line_number: number;
  snippet?: string;
}

/** 功能建议条目（由 Agent 返回，端侧渲染为可点击按钮） */
export interface ChatAction {
  type: 'select_agent' | 'run_skill' | 'open_view';
  label: string;
  skill_id?: string;
  agent_id?: string;
  view?: string;
}

/** 视图底部 Agent 面板的精简条目 */
export interface ViewAgentInfo {
  id: string;
  name: string;
  domain: string;
  description?: string;
}

/** 视图底部 Skill 面板的精简条目 */
export interface ViewSkillInfo {
  id: string;
  name: string;
  version: string;
  domain: string;
  description?: string;
}

/** 对话视图依赖的宿主能力（由 extension.ts 注入，避免循环依赖） */
export interface ChatViewDeps {
  getBridge: () => Promise<MCPBridgeClient>;
  getActiveAgentId: () => string | null;
  getActiveProjectId: () => string | null;
  /** 选择 Agent；传入 agentId 时直接切换，否则弹 QuickPick */
  selectAgent: (agentId?: string) => Promise<void>;
  /** 执行 Skill，返回执行结果行（用于回显到聊天） */
  runSkillById: (skillId: string) => Promise<string[]>;
  /** 打开文件并定位到行号（F-17 溯源跳转） */
  openSource: (file: string, line: number) => Promise<void>;
  /** 获取 Agent 列表（底部 Agent 面板） */
  getAgents: () => Promise<ViewAgentInfo[]>;
  /** 获取当前 Agent 的 Skill 列表（底部 Skill 面板） */
  getSkillList: () => ViewSkillInfo[];
  /** 同步 Skill 到本地缓存（底部 Skill 面板「同步」按钮） */
  syncSkills: () => Promise<void>;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'experthub.chatView';

  private view: vscode.WebviewView | undefined;
  private history: ChatHistoryEntry[] = [];
  private readonly deps: ChatViewDeps;

  constructor(deps: ChatViewDeps) {
    this.deps = deps;
  }

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.html = this.renderHtml();
    webviewView.webview.onDidReceiveMessage((msg) => {
      void this.handleMessage(msg);
    });
    webviewView.onDidDispose(() => {
      this.view = undefined;
    });
    void this.postInit();
  }

  /** 外部调用：Agent/项目切换后刷新状态 */
  refresh(): void {
    void this.postInit();
  }

  /** 推送初始化数据：会话历史 + 底部 Agent / Skill 面板数据 */
  private async postInit(): Promise<void> {
    if (!this.view) return;
    let agents: ViewAgentInfo[] = [];
    try {
      agents = await this.deps.getAgents();
    } catch { /* 面板显示空态即可 */ }
    let skills: ViewSkillInfo[] = [];
    try {
      skills = this.deps.getSkillList();
    } catch { /* 面板显示空态即可 */ }
    void this.view.webview.postMessage({
      type: 'init',
      agentId: this.deps.getActiveAgentId(),
      projectId: this.deps.getActiveProjectId(),
      history: this.history,
      agents,
      skills,
    });
  }

  private async handleMessage(msg: any): Promise<void> {
    const view = this.view;
    if (!view) return;
    switch (msg?.type) {
      case 'ready':
        this.postInit();
        break;
      case 'send': {
        const text = String(msg.text ?? '').trim();
        if (text) await this.handleSend(view, text);
        break;
      }
      case 'clear':
        this.history = [];
        this.postInit();
        break;
      case 'action':
        if (msg.action) await this.handleAction(view, msg.action as ChatAction);
        break;
      case 'selectAgent':
        // 底部 Agent 面板：点击条目直接切换 Agent（F-15）
        if (msg.agentId) await this.deps.selectAgent(String(msg.agentId));
        break;
      case 'runSkill':
        // 底部 Skill 面板：点击条目执行 Skill，结果回显到聊天
        if (msg.skillId) {
          await this.handleAction(view, {
            type: 'run_skill',
            label: String(msg.label || msg.skillId),
            skill_id: String(msg.skillId),
          });
        }
        break;
      case 'syncSkills':
        // 底部 Skill 面板：同步远端 Skill 到本地缓存（F-10/F-18）
        try {
          await this.deps.syncSkills();
        } catch { /* 宿主已弹错误提示 */ }
        break;
      case 'openSource':
        if (msg.file) await this.deps.openSource(msg.file, Number(msg.line) || 0);
        break;
      default:
        break;
    }
  }

  /** 发送用户消息 → 调 MCP chat（带多轮 history 与编辑器上下文）→ 追加回答 */
  private async handleSend(view: vscode.WebviewView, text: string): Promise<void> {
    this.history.push({ role: 'user', content: text });
    void view.webview.postMessage({ type: 'user', text });
    void view.webview.postMessage({ type: 'busy', busy: true });
    try {
      const b = await this.deps.getBridge();
      // F-16 上下文注入
      const editor = vscode.window.activeTextEditor;
      const context = {
        currentFile: editor?.document.uri.fsPath ?? null,
        selectedText: editor ? editor.document.getText(editor.selection) : null,
        cursorPosition: editor
          ? `${editor.selection.active.line + 1}:${editor.selection.active.character + 1}`
          : null,
      };
      const res = await b.callTool('chat', {
        question: text,
        history: this.history,
        context,
      });
      const answer = res.content[0]?.text ?? '';
      let sources: ChatSource[] = [];
      let actions: ChatAction[] = [];
      if (res.content.length > 1) {
        try {
          sources = JSON.parse(res.content[1].text).sources || [];
        } catch { /* ignore */ }
      }
      if (res.content.length > 2) {
        try {
          actions = JSON.parse(res.content[2].text).actions || [];
        } catch { /* ignore */ }
      }
      this.history.push({ role: 'assistant', content: answer });
      void view.webview.postMessage({ type: 'assistant', answer, sources, actions });
    } catch (err: any) {
      void view.webview.postMessage({
        type: 'system',
        text: `MCP 调用失败：${err?.message ?? err}`,
      });
    } finally {
      void view.webview.postMessage({ type: 'busy', busy: false });
    }
  }

  /** 处理 Agent 返回的功能建议（通过对话选择功能） */
  private async handleAction(view: vscode.WebviewView, action: ChatAction): Promise<void> {
    void view.webview.postMessage({ type: 'busy', busy: true });
    try {
      if (action.type === 'select_agent' && action.agent_id) {
        await this.deps.selectAgent(action.agent_id);
        void view.webview.postMessage({
          type: 'system',
          text: `已切换到 ${action.label}，并同步 Skill。可在左侧 Agents 视图查看。`,
        });
      } else if (action.type === 'run_skill' && action.skill_id) {
        const lines = await this.deps.runSkillById(action.skill_id);
        const summary = lines.join('\n');
        this.history.push({ role: 'assistant', content: `【Skill 执行结果】\n${summary}` });
        void view.webview.postMessage({
          type: 'assistant',
          answer: `Skill「${action.label}」执行完成：\n\n${summary}`,
          sources: [],
          actions: [],
        });
      } else if (action.type === 'open_view' && action.view) {
        await vscode.commands.executeCommand(`${action.view}.focus`);
        void view.webview.postMessage({ type: 'system', text: `已打开 ${action.label}。` });
      }
    } catch (err: any) {
      void view.webview.postMessage({
        type: 'system',
        text: `操作失败：${err?.message ?? err}`,
      });
    } finally {
      void view.webview.postMessage({ type: 'busy', busy: false });
    }
  }

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  private renderHtml(): string {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<!-- 关键：VS Code Webview 默认禁止内联脚本（script-src 'none'），
     必须显式声明 CSP 允许 'unsafe-inline'，否则本页 JS 不会执行，发送按钮无响应 -->
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;">
<style>
  :root {
    --bg: var(--vscode-sideBar-background, #1e1e1e);
    --fg: var(--vscode-sideBar-foreground, #cccccc);
    --bubble-user: var(--vscode-button-background, #0e639c);
    --bubble-user-fg: var(--vscode-button-foreground, #ffffff);
    --bubble-agent: var(--vscode-editorWidget-background, #252526);
    --border: var(--vscode-panel-border, #3c3c3c);
    --muted: var(--vscode-descriptionForeground, #9d9d9d);
    --accent: var(--vscode-textLink-foreground, #3794ff);
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column;
    background: var(--bg); color: var(--fg);
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
  }
  header {
    padding: 8px 12px; border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  header .title { font-weight: 600; }
  header .status { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #ffffff);
    border: none; border-radius: 3px; padding: 4px 10px; cursor: pointer;
    font-size: 12px;
  }
  button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  button.secondary { background: transparent; color: var(--muted); border: 1px solid var(--border); }
  #messages { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .msg { max-width: 92%; padding: 8px 10px; border-radius: 8px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
  .msg.user { align-self: flex-end; background: var(--bubble-user); color: var(--bubble-user-fg); }
  .msg.agent { align-self: flex-start; background: var(--bubble-agent); border: 1px solid var(--border); }
  .msg.system { align-self: center; background: transparent; color: var(--muted); font-size: 12px; border: none; }
  .msg.typing { align-self: flex-start; color: var(--muted); font-style: italic; }
  .msg code { background: rgba(127,127,127,.2); padding: 1px 4px; border-radius: 3px; font-family: var(--vscode-editor-font-family, monospace); }
  .msg pre { background: rgba(0,0,0,.3); padding: 8px; border-radius: 6px; overflow-x: auto; }
  .msg pre code { background: transparent; padding: 0; }
  .meta { font-size: 11px; margin-top: 6px; color: var(--muted); }
  .meta a { color: var(--accent); cursor: pointer; text-decoration: none; margin-right: 8px; }
  .meta a:hover { text-decoration: underline; }
  .actions { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
  .actions button { background: transparent; border: 1px solid var(--accent); color: var(--accent); border-radius: 12px; padding: 3px 10px; font-size: 12px; }
  .actions button:hover { background: rgba(55,148,255,.15); }
  footer { padding: 10px 14px; border-top: 1px solid var(--border); display: flex; gap: 8px; align-items: stretch; }
  textarea {
    flex: 1; resize: none; min-height: 56px; max-height: 200px;
    background: var(--vscode-input-background, #3c3c3c);
    color: var(--vscode-input-foreground, #cccccc);
    border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px;
    font-family: inherit; font-size: 14px; line-height: 1.5; outline: none;
  }
  textarea:focus { border-color: var(--accent); }
  footer button { align-self: flex-end; padding: 8px 18px; font-size: 13px; border-radius: 4px; }
  .empty { color: var(--muted); text-align: center; margin: 24px 12px; line-height: 1.7; }
  .empty code { background: rgba(127,127,127,.2); padding: 1px 5px; border-radius: 3px; }

  /* ---- 品字形布局：上 68% 对话区，下 32% 分 Agent / Skill 两栏并排 ---- */
  #main-chat { flex: 0 0 68%; min-height: 0; display: flex; flex-direction: column; }
  #bottom { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: row; border-top: 1px solid var(--border); }
  #agents-panel, #skills-panel { flex: 1 1 50%; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
  #agents-panel { border-right: 1px solid var(--border); }
  .panel-title { padding: 6px 10px; font-size: 11px; font-weight: 600; letter-spacing: .5px; color: var(--muted); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .panel-title .act { cursor: pointer; color: var(--accent); font-weight: 400; }
  .panel-title .act:hover { text-decoration: underline; }
  .panel-body { flex: 1; overflow-y: auto; padding: 6px; }
  .agent-item, .skill-item { padding: 6px 8px; border-radius: 4px; cursor: pointer; margin-bottom: 3px; border: 1px solid transparent; }
  .agent-item:hover, .skill-item:hover { background: rgba(127,127,127,.15); }
  .agent-item.active { background: rgba(55,148,255,.12); border-color: var(--accent); }
  .agent-item .nm { font-weight: 600; font-size: 12px; }
  .agent-item .dm, .skill-item .dm { color: var(--muted); font-size: 11px; margin-top: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .skill-item .nm { font-weight: 500; font-size: 12px; display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .skill-item .ver { color: var(--muted); font-size: 10px; flex-shrink: 0; }
  .panel-empty { color: var(--muted); font-size: 12px; padding: 10px 8px; line-height: 1.6; }
</style>
</head>
<body>
<div id="main-chat">
<header>
  <span class="title">ExpertHub 对话</span>
  <span class="status" id="status">未选择 Agent</span>
</header>
<div id="messages"></div>
<footer>
  <textarea id="input" rows="3" placeholder="向领域专家提问…（Enter 发送，Shift+Enter 换行）"></textarea>
  <button id="send">发送</button>
</footer>
</div>
<div id="bottom">
  <div id="agents-panel">
    <div class="panel-title">Agent <span class="act" id="agents-refresh" title="刷新 Agent 列表">刷新</span></div>
    <div class="panel-body" id="agents-list"></div>
  </div>
  <div id="skills-panel">
    <div class="panel-title">Skills <span class="act" id="skills-sync" title="从远端同步 Skills 到本地缓存">同步</span></div>
    <div class="panel-body" id="skills-list"></div>
  </div>
</div>
<script>
(function () {
  const vscode = acquireVsCodeApi();
  const messagesEl = document.getElementById('messages');
  const inputEl = document.getElementById('input');
  const sendBtn = document.getElementById('send');
  const statusEl = document.getElementById('status');
  const agentsEl = document.getElementById('agents-list');
  const skillsEl = document.getElementById('skills-list');
  const agentsRefreshEl = document.getElementById('agents-refresh');
  const skillsSyncEl = document.getElementById('skills-sync');
  let busy = false;
  let activeAgent = null;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  // 极简 Markdown：代码块 / 行内代码
  // 注意：反引号用 fromCharCode(96) 构造；正则中的换行转义须写作双反斜杠加字母 n，
  // 否则会被外层模板字符串提前转成真实换行，导致正则语法错误（本段注释禁止出现反斜杠 n 序列）
  var BT = String.fromCharCode(96);
  function md(text) {
    var parts = text.split(BT + BT + BT);
    return parts.map(function (p, i) {
      if (i % 2 === 1) return '<pre><code>' + esc(p.replace(/^[a-z]*\\n?/, '')) + '</code></pre>';
      return esc(p).replace(new RegExp(BT + '([^' + BT + ']+)' + BT, 'g'), '<code>$1</code>');
    }).join('');
  }

  function addUser(text) {
    const el = document.createElement('div');
    el.className = 'msg user';
    el.innerHTML = md(text);
    messagesEl.appendChild(el);
  }
  function addAgent(msg) {
    const el = document.createElement('div');
    el.className = 'msg agent';
    el.innerHTML = md(msg.answer || '');
    // 溯源
    if (msg.sources && msg.sources.length) {
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.innerHTML = '溯源：';
      msg.sources.forEach((s, idx) => {
        const a = document.createElement('a');
        a.textContent = (s.file_path || '') + ':' + (s.line_number || 0);
        a.title = (s.snippet || '') + '（点击跳转）';
        a.addEventListener('click', () => {
          vscode.postMessage({ type: 'openSource', file: s.file_path, line: s.line_number });
        });
        meta.appendChild(a);
        if (idx < msg.sources.length - 1) meta.appendChild(document.createTextNode(' '));
      });
      el.appendChild(meta);
    }
    // 功能建议按钮
    if (msg.actions && msg.actions.length) {
      const box = document.createElement('div');
      box.className = 'actions';
      msg.actions.forEach((act) => {
        const b = document.createElement('button');
        b.textContent = act.label || act.type;
        b.addEventListener('click', () => vscode.postMessage({ type: 'action', action: act }));
        box.appendChild(b);
      });
      el.appendChild(box);
    }
    messagesEl.appendChild(el);
  }
  function addSystem(text) {
    const el = document.createElement('div');
    el.className = 'msg system';
    el.textContent = text;
    messagesEl.appendChild(el);
  }
  function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

  /* ---- 底部 Agent 面板 ---- */
  function renderAgents(list) {
    agentsEl.innerHTML = '';
    if (!list || !list.length) {
      const d = document.createElement('div');
      d.className = 'panel-empty';
      d.textContent = '未获取到 Agent 列表，点击「刷新」重试';
      agentsEl.appendChild(d);
      return;
    }
    list.forEach(function (a) {
      const el = document.createElement('div');
      el.className = 'agent-item' + (a.id === activeAgent ? ' active' : '');
      const nm = document.createElement('div');
      nm.className = 'nm';
      nm.textContent = a.name || a.id;
      const dm = document.createElement('div');
      dm.className = 'dm';
      dm.textContent = a.domain || '';
      el.appendChild(nm);
      el.appendChild(dm);
      el.title = a.description || '';
      el.addEventListener('click', function () {
        vscode.postMessage({ type: 'selectAgent', agentId: a.id });
      });
      agentsEl.appendChild(el);
    });
  }

  /* ---- 底部 Skill 面板 ---- */
  function renderSkills(list) {
    skillsEl.innerHTML = '';
    if (!list || !list.length) {
      const d = document.createElement('div');
      d.className = 'panel-empty';
      d.textContent = activeAgent
        ? '暂无 Skill，点击右上角「同步」拉取远端 Skill'
        : '请先在底部 Agent 面板选择一个 Agent';
      agentsEl.querySelectorAll('.agent-item').forEach(function (it) { it.classList.remove('active'); });
      skillsEl.appendChild(d);
      return;
    }
    list.forEach(function (s) {
      const el = document.createElement('div');
      el.className = 'skill-item';
      const nm = document.createElement('div');
      nm.className = 'nm';
      const nmTxt = document.createElement('span');
      nmTxt.textContent = s.name || s.id;
      const ver = document.createElement('span');
      ver.className = 'ver';
      ver.textContent = 'v' + (s.version || '');
      nm.appendChild(nmTxt);
      nm.appendChild(ver);
      const dm = document.createElement('div');
      dm.className = 'dm';
      dm.textContent = (s.domain || '') + (s.description ? ' · ' + s.description : '');
      el.appendChild(nm);
      el.appendChild(dm);
      el.title = '点击运行 Skill';
      el.addEventListener('click', function () {
        vscode.postMessage({ type: 'runSkill', skillId: s.id, label: s.name || s.id });
      });
      skillsEl.appendChild(el);
    });
  }

  function send() {
    if (busy) return;
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = '';
    vscode.postMessage({ type: 'send', text });
  }

  sendBtn.addEventListener('click', send);
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  // 面板操作：刷新 Agent 列表 / 同步 Skills
  agentsRefreshEl.addEventListener('click', () => vscode.postMessage({ type: 'ready' }));
  skillsSyncEl.addEventListener('click', () => vscode.postMessage({ type: 'syncSkills' }));

  window.addEventListener('message', (event) => {
    const msg = event.data;
    switch (msg.type) {
      case 'init':
        activeAgent = msg.agentId || null;
        statusEl.textContent = msg.agentId
          ? ('Agent：' + msg.agentId + ' ｜ 项目：' + (msg.projectId || 'proj_default'))
          : '未选择 Agent';
        renderAgents(msg.agents || []);
        renderSkills(msg.skills || []);
        messagesEl.innerHTML = '';
        if (!msg.history || !msg.history.length) {
          addSystem('你好，我是 ExpertHub 领域专家助手。选择 Agent 后即可对话；也可直接提问，我会自动匹配领域并给出可执行建议。');
        } else {
          msg.history.forEach((h) => h.role === 'user' ? addUser(h.content) : addAgent({ answer: h.content, sources: [], actions: [] }));
        }
        scrollBottom();
        break;
      case 'user':
        addUser(msg.text); scrollBottom(); break;
      case 'assistant':
        addAgent(msg); scrollBottom(); break;
      case 'system':
        addSystem(msg.text); scrollBottom(); break;
      case 'busy':
        busy = !!msg.busy;
        sendBtn.disabled = busy;
        sendBtn.textContent = busy ? '…' : '发送';
        if (busy) {
          const t = document.createElement('div');
          t.className = 'msg typing';
          t.textContent = '领域专家正在思考…';
          t.id = 'typing';
          messagesEl.appendChild(t);
          scrollBottom();
        } else {
          const t = document.getElementById('typing');
          if (t) t.remove();
        }
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  }
}
