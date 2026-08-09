// =============================================================================
// src/bridge/client.ts —— MCP Bridge 客户端适配
//
// 提供 MCPBridgeClient 接口的实现，可通过 stdio 子进程连接 mock bridge。
//
// 本实现使用 @modelcontextprotocol/sdk（Kilo Code 同款），若 SDK 未安装或
// 需要轻量运行，可回退到脚本 scripts/self-test.js 的纯 Node 方式。
// 设计目标：接口可替换 —— 未来替换为真实专家 Agent MCP Bridge 时，
// 只需改变 command 参数，无需改动业务层。
// =============================================================================

import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { MCPBridgeClient } from '../skill/types.js';
import * as readline from 'node:readline';

export interface BridgeConfig {
  /** 启动命令数组，如 ["node", "./mock/mcp-bridge.js"] */
  command: string[];
  /** 工作目录 */
  cwd: string;
  /** 注入的环境变量，如 { API_KEY: "xxx" } */
  environment?: Record<string, string>;
  /** 超时（毫秒） */
  timeout?: number;
}

/**
 * 基于 stdio JSON-RPC 的轻量 MCP 客户端。
 * 不依赖 @modelcontextprotocol/sdk，保证无第三方包也可运行（Kilo Code 场景下
 * 通常已有 SDK，此实现作为独立可验证的最小客户端）。
 */
export class StdioMCPClient implements MCPBridgeClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private msgId = 0;
  private readonly pending = new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }>();
  private readonly config: BridgeConfig;

  constructor(config: BridgeConfig) {
    this.config = config;
  }

  /** 启动子进程并完成 initialize 握手（spawn 因 ENOENT 失败时自动降级 shell 模式重试一次） */
  async connect(): Promise<void> {
    try {
      await this.tryConnect(false);
    } catch (err) {
      if (this.lastSpawnError.includes('ENOENT')) {
        process.stderr.write('[exhub-diagnose] 直接 spawn 失败(ENOENT)，改用 shell 模式重试…\n');
        try {
          await this.tryConnect(true);
          return;
        } catch (err2) {
          this.dumpDiagnose(err2);
          throw err2;
        }
      }
      this.dumpDiagnose(err);
      throw err;
    }
  }

  private lastSpawnError = '';
  private stderrBuf = '';
  private stdoutBuf = '';

  private async tryConnect(useShell: boolean): Promise<void> {
    const env = { ...process.env, ...(this.config.environment || {}) };
    const [cmd, ...args] = this.config.command;
    this.lastSpawnError = '';
    this.stderrBuf = '';
    this.stdoutBuf = '';

    process.stderr.write(
      `[exhub-diagnose] 启动 bridge: ${cmd} ${args.join(' ')} (cwd=${this.config.cwd}, shell=${useShell})\n`
    );

    this.child = spawn(cmd, args, {
      cwd: this.config.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: useShell,
    });

    // spawn 失败（如 node 不在 PATH）时立即打印到扩展宿主控制台，便于诊断
    this.child.on('error', (err: Error) => {
      this.lastSpawnError = err.message;
      process.stderr.write(`[exhub-diagnose] spawn 失败: ${err.message}\n`);
    });
    this.child.on('exit', (code, signal) => {
      process.stderr.write(`[exhub-diagnose] bridge 进程退出 code=${code} signal=${signal}\n`);
    });

    this.rl = readline.createInterface({ input: this.child.stdout, terminal: false });
    this.rl.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line);
        const pending = this.pending.get(msg.id);
        if (pending) {
          this.pending.delete(msg.id);
          if (msg.error) pending.reject(new Error(msg.error.message));
          else pending.resolve(msg);
        }
      } catch {
        /* 忽略非 JSON */
      }
    });
    this.child.stdout.on('data', (d) => {
      this.stdoutBuf = (this.stdoutBuf + d.toString()).slice(-800);
    });
    this.child.stderr.on('data', (d) => {
      const s = d.toString();
      this.stderrBuf = (this.stderrBuf + s).slice(-800);
      process.stderr.write(`[bridge stderr] ${s}`);
    });

    const timeout = setTimeout(() => {
      this.child?.kill();
    }, this.config.timeout || 30000);

    try {
      // initialize 握手
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'experthub-extension', version: '0.1.0' },
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  /** 连接失败时输出完整诊断信息到扩展宿主控制台 */
  private dumpDiagnose(err: unknown): void {
    process.stderr.write('[exhub-diagnose] === 连接失败诊断 ===\n');
    process.stderr.write(`[exhub-diagnose] 错误: ${err instanceof Error ? err.message : String(err)}\n`);
    process.stderr.write(`[exhub-diagnose] 命令: ${this.config.command.join(' ')}\n`);
    process.stderr.write(`[exhub-diagnose] cwd: ${this.config.cwd}\n`);
    process.stderr.write(`[exhub-diagnose] spawn错误: ${this.lastSpawnError || '(无)'}\n`);
    process.stderr.write(`[exhub-diagnose] stdout: ${this.stdoutBuf || '(空)'}\n`);
    process.stderr.write(`[exhub-diagnose] stderr: ${this.stderrBuf || '(空)'}\n`);
  }

  async callTool(name: string, args: unknown): Promise<{ content: { type: string; text: string }[] }> {
    const res = await this.request('tools/call', { name, arguments: args });
    return res.result as { content: { type: string; text: string }[] };
  }

  private request(method: string, params: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.msgId;
      this.pending.set(id, { resolve, reject });
      this.child!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      // 简单超时保护
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`MCP 调用超时：${method}`));
        }
      }, 15000);
    });
  }

  disconnect(): void {
    this.rl?.close();
    this.child?.stdin.end();
    this.child?.kill();
    this.child = null;
  }
}
