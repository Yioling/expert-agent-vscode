// =============================================================================
// mock-data.js —— Mock 专家 Agent MCP Bridge 的数据源
//
// 本文件是【独立、无第三方依赖】的 CommonJS 模块，供 mock/mcp-bridge.js 使用。
// 数据对齐 PRD UC-CROSS-06 的 6 维新人引导结构：
//   领域全景 / Bringup SOP / 日常开发任务 / 调试工具箱 / 测试与认证 / 跨领域耦合
// =============================================================================
'use strict';

// ---------------------------------------------------------------------------
// 领域 Agent 列表（list_agents 返回）
// ---------------------------------------------------------------------------
const AGENTS = [
  {
    id: 'agent_charging',
    name: '充电领域专家',
    domain: 'charging',
    description:
      '覆盖充电 Bringup、JEITA 温度保护、USB-PD 快充协商、fuel gauge 校准等。面向 SW5100 / PM7250B + BQ25970 平台。',
  },
  {
    id: 'agent_lcd',
    name: 'LCD 显示领域专家',
    domain: 'lcd',
    description:
      '覆盖显示驱动 Bringup、MIPI DSI 调参、背光控制、DFR/分辨率适配等。面向高通显示子系统。',
  },
];

// ---------------------------------------------------------------------------
// Skill 定义
// 对齐 UC-CROSS-06：以充电领域新人为例，每维展开为一个独立 Skill。
// skill 表字段（对齐 PRD §5.0 与指令契约）：
//   id / name / version / domain / description / checksum / updated_at
// ---------------------------------------------------------------------------
const SKILLS = {
  charging: [
    {
      id: 'charging_landscape',
      name: '充电领域全景',
      version: '1.2.0',
      domain: 'charging',
      description:
        '第 1 维：充电子系统模块构成（charger IC / fuel gauge / PMIC）、关键标准（JEITA / USB-PD / QC）。',
      checksum: 'c3f9a1e2b8d04f6a',
      updated_at: '2026-07-20T08:00:00Z',
    },
    {
      id: 'charging_bringup_sop',
      name: '充电 Bringup SOP',
      version: '1.1.0',
      domain: 'charging',
      description:
        '第 2 维：从零点亮充电功能的完整步骤——内核配置、DTS 节点、驱动加载顺序、验证方法。',
      checksum: '9e2b7d0a4f6c81e3',
      updated_at: '2026-07-21T08:00:00Z',
    },
    {
      id: 'charging_daily_tasks',
      name: '充电日常开发任务',
      version: '1.0.0',
      domain: 'charging',
      description:
        '第 3 维：典型开发任务、涉及文件、编译/烧录命令（对应对齐 F-10 代码定位能力）。',
      checksum: '5a1d8c3b7e0f2a64',
      updated_at: '2026-07-22T08:00:00Z',
    },
    {
      id: 'charging_debug_toolbox',
      name: '充电调试工具箱',
      version: '1.3.0',
      domain: 'charging',
      description:
        '第 4 维：排查看哪些 log（dmesg / logcat / debugfs）、常用排查路径、高频故障模式。',
      checksum: 'e7f3b0d29a4c6e18',
      updated_at: '2026-07-23T08:00:00Z',
    },
    {
      id: 'charging_test_cert',
      name: '充电测试与认证',
      version: '1.0.0',
      domain: 'charging',
      description:
        '第 5 维：充电需过的测试（温升/循环/快充兼容性）、行业认证、软件侧准备事项。',
      checksum: '1b6d0a4e2c8f39a7',
      updated_at: '2026-07-24T08:00:00Z',
    },
    {
      id: 'charging_cross_domain',
      name: '充电跨领域耦合',
      version: '1.0.0',
      domain: 'charging',
      description:
        '第 6 维：充电与温控、功耗、USB 的交互关系；排查时需联动的领域。',
      checksum: 'd4a7c2e5b18f06d9',
      updated_at: '2026-07-25T08:00:00Z',
    },
  ],
  lcd: [
    {
      id: 'lcd_bringup_sop',
      name: 'LCD 显示 Bringup SOP',
      version: '1.0.0',
      domain: 'lcd',
      description: '第 2 维（LCD）：MIPI DSI 点亮流程——时序配置、panel 驱动、背光。',
      checksum: 'c8f2e0b17d4a9365',
      updated_at: '2026-07-26T08:00:00Z',
    },
    {
      id: 'lcd_debug_toolbox',
      name: 'LCD 调试工具箱',
      version: '1.1.0',
      domain: 'lcd',
      description: '第 4 维（LCD）：画面异常排查（花屏/闪屏/白屏）、dmesg / framebuffer 检查。',
      checksum: 'f3a8c5e04b2d71f6',
      updated_at: '2026-07-27T08:00:00Z',
    },
  ],
};

// ---------------------------------------------------------------------------
// Skill 完整定义（get_skill 返回）
// 每个 Skill 由若干 step 组成，action 类型仅限 4 种：
//   navigate（在 VS Code 打开 target 文件）
//   check   （提示用户检查 target 配置项）
//   input   （收集用户输入）
//   verify  （展示验证方法）
// 每步可带可空的 knowledge_query，若非空则端侧调 MCP chat 获取云端知识。
// ---------------------------------------------------------------------------
const SKILL_DEFINITIONS = {
  charging_bringup_sop: {
    id: 'charging_bringup_sop',
    name: '充电 Bringup SOP',
    version: '1.1.0',
    checksum: '9e2b7d0a4f6c81e3',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '了解充电硬件架构',
          guidance:
            '本平台充电架构为 PM7250B + BQ25970（主充）+ BQ25601（辅充）。先确认你的具体硬件平台与充电 IC。',
          action: 'check',
          target: 'arch/arm64/boot/dts/qcom/sw5100-sony-battery.dtsi',
          knowledge_query:
            'SW5100 平台的充电硬件架构是怎样的？PM7250B 与 BQ25970 分别负责什么？',
        },
        {
          step_number: 2,
          title: '检查内核 config 使能',
          guidance: '确认充电相关 Kconfig 已使能 CONFIG_CHARGER_BQ25970 / CONFIG_POWER_SUPPLY 等。',
          action: 'check',
          target: 'arch/arm64/configs/vendor_defconfig',
          knowledge_query: null,
        },
        {
          step_number: 3,
          title: '核对 DTS 节点配置',
          guidance: '打开电池 DTS 文件，核对 jeita-thresholds、battery-profile 等节点。',
          action: 'navigate',
          target: 'arch/arm64/boot/dts/qcom/sw5100-sony-battery.dtsi',
          knowledge_query: 'JEITA 温度保护阈值如何在 DTS 中配置？',
        },
        {
          step_number: 4,
          title: '确认驱动加载顺序',
          guidance: '确认 charger 驱动在 PMIC 与 fuel gauge 之后加载，检查 dmesg 中的 probe 日志。',
          action: 'check',
          target: 'drivers/power/supply/qcom/bq25970_charger.c',
          knowledge_query: 'BQ25970 驱动 probe 顺序依赖哪些子系统？',
        },
        {
          step_number: 5,
          title: '验证充电功能',
          guidance:
            '使用 adb 验证电池节点状态：cat /sys/class/power_supply/battery/temp 与 status。',
          action: 'verify',
          target: null,
          knowledge_query: '如何验证充电功能是否正常点亮？需要看哪些节点？',
        },
      ],
    },
  },
  charging_landscape: {
    id: 'charging_landscape',
    name: '充电领域全景',
    version: '1.2.0',
    checksum: 'c3f9a1e2b8d04f6a',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '认识充电子系统模块',
          guidance:
            '充电由 charger IC（BQ25970）、fuel gauge（电量计）、PMIC（PM7250B）组成。先建立整体认知。',
          action: 'check',
          target: null,
          knowledge_query: '充电子系统由哪些模块组成？charger IC / fuel gauge / PMIC 各负责什么？',
        },
        {
          step_number: 2,
          title: '了解关键标准',
          guidance: '充电涉及 JEITA（温度）、USB-PD / QC（快充协商）等行业标准。',
          action: 'check',
          target: null,
          knowledge_query: '充电涉及哪些标准？JEITA / USB-PD / QC 分别约束什么？',
        },
      ],
    },
  },
  charging_daily_tasks: {
    id: 'charging_daily_tasks',
    name: '充电日常开发任务',
    version: '1.0.0',
    checksum: '5a1d8c3b7e0f2a64',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '列出典型开发任务',
          guidance: '本领域典型任务：调充电曲线、适配新电池、修快充协商、校准电量计。',
          action: 'check',
          target: null,
          knowledge_query: '充电领域的典型开发任务有哪些？通常改哪些文件、跑什么命令？',
        },
        {
          step_number: 2,
          title: '打开主要涉及文件',
          guidance: '充电开发主要涉及 drivers/power/supply/ 与 DTS 文件。',
          action: 'navigate',
          target: 'drivers/power/supply/qcom/bq25970_charger.c',
          knowledge_query: null,
        },
      ],
    },
  },
  charging_debug_toolbox: {
    id: 'charging_debug_toolbox',
    name: '充电调试工具箱',
    version: '1.3.0',
    checksum: 'e7f3b0d29a4c6e18',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '确定日志入口',
          guidance: '充电排查主要看 dmesg / logcat / debugfs 中的 power_supply 与 charger 日志。',
          action: 'check',
          target: '/sys/kernel/debug',
          knowledge_query: '充电问题排查应看哪些 log？常用排查路径是什么？',
        },
        {
          step_number: 2,
          title: '检查 sysfs 节点',
          guidance: '查看 /sys/class/power_supply/battery/{status,temp,current_now}。',
          action: 'navigate',
          target: '/sys/class/power_supply/battery',
          knowledge_query: null,
        },
      ],
    },
  },
  charging_test_cert: {
    id: 'charging_test_cert',
    name: '充电测试与认证',
    version: '1.0.0',
    checksum: '1b6d0a4e2c8f39a7',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '了解测试项',
          guidance: '充电需过温升、循环、快充兼容性等测试，部分需行业认证。',
          action: 'check',
          target: null,
          knowledge_query: '充电要过哪些测试（温升/循环/快充兼容性）？是否有行业认证？',
        },
        {
          step_number: 2,
          title: '确认软件侧准备',
          guidance: '确认软件侧对测试/认证要准备哪些开关、log 与参数。',
          action: 'verify',
          target: null,
          knowledge_query: null,
        },
      ],
    },
  },
  charging_cross_domain: {
    id: 'charging_cross_domain',
    name: '充电跨领域耦合',
    version: '1.0.0',
    checksum: 'd4a7c2e5b18f06d9',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '识别耦合领域',
          guidance: '充电与温控、功耗、USB 子系统强耦合，排查时需联动。',
          action: 'check',
          target: null,
          knowledge_query: '充电与温控、功耗、USB 的交互关系是什么？排查时需联动哪些领域？',
        },
      ],
    },
  },
  lcd_bringup_sop: {
    id: 'lcd_bringup_sop',
    name: 'LCD 显示 Bringup SOP',
    version: '1.0.0',
    checksum: 'c8f2e0b17d4a9365',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '配置 MIPI DSI 时序',
          guidance: '确认 panel 的 MIPI DSI 时序参数（clock、lanes、porch）配置正确。',
          action: 'navigate',
          target: 'arch/arm64/boot/dts/qcom/panel.dtsi',
          knowledge_query: 'LCD 点亮需要配置哪些 MIPI DSI 时序参数？',
        },
        {
          step_number: 2,
          title: '验证背光与显示',
          guidance: '确认背光亮度可控、显示画面正常无花屏。',
          action: 'verify',
          target: null,
          knowledge_query: null,
        },
      ],
    },
  },
  lcd_debug_toolbox: {
    id: 'lcd_debug_toolbox',
    name: 'LCD 调试工具箱',
    version: '1.1.0',
    checksum: 'f3a8c5e04b2d71f6',
    definition: {
      steps: [
        {
          step_number: 1,
          title: '判断画面异常类型',
          guidance: '花屏/闪屏/白屏各有不同排查路径，先判断异常类型。',
          action: 'check',
          target: null,
          knowledge_query: 'LCD 花屏/闪屏/白屏分别如何排查？',
        },
        {
          step_number: 2,
          title: '检查 framebuffer 与 log',
          guidance: '查看 framebuffer 状态与 dmesg 中的显示驱动日志。',
          action: 'navigate',
          target: 'drivers/gpu/drm/panel',
          knowledge_query: null,
        },
      ],
    },
  },
};

// ---------------------------------------------------------------------------
// 对话回答模板（chat 返回，带 sources[] 溯源 + actions[] 功能建议）
// - sources：文件路径 + 行号，端侧据此注册可点击跳转（F-17）
// - actions：功能建议，端侧渲染为可点击按钮，实现「通过对话选择功能」（F-9/F-10）
// ---------------------------------------------------------------------------
function buildChatAnswer(question, context, history) {
  const q = (question || '').toLowerCase();
  const file = context && context.currentFile ? context.currentFile : 'drivers/power/supply/qcom/bq25970_charger.c';
  const lastTurn = Array.isArray(history) && history.length > 0 ? history[history.length - 1] : null;

  // 意图识别（mock 版，仅做关键词匹配；真实实现由云端 Agent 完成）
  const wantsCharging = q.includes('充电') || q.includes('charging') || q.includes('charger') || q.includes('快充') || q.includes('电池');
  const wantsLcd = q.includes('lcd') || q.includes('显示') || q.includes('屏幕') || q.includes('背光') || q.includes('面板');
  const wantsBringup = q.includes('bringup') || q.includes('sop') || q.includes('点亮') || q.includes('初始化');
  const wantsDebug = q.includes('调试') || q.includes('debug') || q.includes('排查') || q.includes('报错') || q.includes('log');
  const wantsSkill = q.includes('skill') || q.includes('技能') || q.includes('目录');
  const wantsJeita = q.includes('jeita') || q.includes('温度');

  let answer;
  const domain = wantsLcd && !wantsCharging ? 'lcd' : 'charging';
  const agentName = domain === 'lcd' ? 'LCD 显示领域专家' : '充电领域专家';

  if (wantsJeita) {
    answer = [
      'JEITA 高温充电保护在 SW5100 平台通过 DTS 的 jeita-thresholds 节点配置：',
      '',
      '  1. 打开电池 DTS：arch/arm64/boot/dts/qcom/sw5100-sony-battery.dtsi',
      '  2. 找到 jeita-thresholds 属性，配置高温阈值区间（如 <0 450> 表示 45°C 进入降额）',
      '  3. 驱动层在 bq25970_charger.c 中根据温度阈值调整充电电流',
      '',
      '（此为 mock 回答，真实回答由云端专家 Agent 检索知识库生成）',
    ].join('\n');
  } else if (wantsLcd || wantsCharging) {
    const lines = [
      '根据 mock 专家 Agent 的回答：',
      '',
      `你提到了「${question || '未提供问题'}」，这属于${domain === 'lcd' ? 'LCD 显示' : '充电'}领域。`,
    ];
    if (lastTurn && lastTurn.role === 'user') {
      lines.push('（结合你之前的对话，我会继续沿用当前上下文）');
    }
    lines.push(
      '',
      `建议关注${domain === 'lcd' ? '显示驱动主文件 drivers/gpu/drm/panel' : '充电驱动主文件 ' + file} 中的相关逻辑。`,
      '检查 probe 注册是否成功、关键节点是否上报正确。',
      '',
      '（此为 mock 回答，真实回答由云端专家 Agent 检索知识库生成）',
    );
    answer = lines.join('\n');
  } else {
    answer = [
      '我可以帮你完成这些事（直接在对话里说即可，或点击下方按钮）：',
      '',
      '  1. 领域问答 —— 问任何充电 / LCD 显示相关技术问题',
      '  2. 代码定位 —— 告诉我寄存器名 / 函数名，我帮你找代码位置',
      '  3. 跨领域指导 —— 比如「我是 LCD 工程师，如何上手充电开发」',
      '  4. 调试辅助 —— 贴报错日志或现象，我给你排查路径',
      '  5. 运行 Skill —— 例如「运行充电 Bringup SOP」',
      '',
      '（此为 mock 回答，真实回答由云端专家 Agent 检索知识库生成）',
    ].join('\n');
  }

  // 溯源字段：文件路径 + 行号，端侧据此注册可点击跳转
  const sources = domain === 'lcd'
    ? [
        {
          file_path: 'drivers/gpu/drm/panel',
          line_number: 120,
          snippet: 'static int panel_probe(struct mipi_dsi_device *dsi)',
        },
        {
          file_path: 'arch/arm64/boot/dts/qcom/panel.dtsi',
          line_number: 30,
          snippet: 'qcom,mdss-dsi-panel-timings { ... }',
        },
      ]
    : [
        {
          file_path: file,
          line_number: 234,
          snippet: 'static int bq25970_charger_probe(struct platform_device *pdev)',
        },
        {
          file_path: 'arch/arm64/boot/dts/qcom/sw5100-sony-battery.dtsi',
          line_number: 45,
          snippet: 'jeita-thresholds = <0 450>;',
        },
      ];

  // 功能建议：让用户通过点击按钮完成「选择 Agent / 运行 Skill / 打开目录」
  const actions = [];
  if (wantsSkill) {
    actions.push({
      type: 'open_view',
      view: 'experthub.skillsView',
      label: '打开 Skill 目录',
    });
  }
  if (wantsBringup) {
    actions.push({
      type: 'run_skill',
      skill_id: domain === 'lcd' ? 'lcd_bringup_sop' : 'charging_bringup_sop',
      label: `运行 Skill：${domain === 'lcd' ? 'LCD 显示 Bringup SOP' : '充电 Bringup SOP'}`,
    });
  }
  if (wantsDebug) {
    actions.push({
      type: 'run_skill',
      skill_id: domain === 'lcd' ? 'lcd_debug_toolbox' : 'charging_debug_toolbox',
      label: `运行 Skill：${domain === 'lcd' ? 'LCD 调试工具箱' : '充电调试工具箱'}`,
    });
  }
  actions.push({
    type: 'select_agent',
    agent_id: domain === 'lcd' ? 'agent_lcd' : 'agent_charging',
    label: `切换到${agentName}`,
  });

  return { answer, sources, actions };
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------
module.exports = {
  AGENTS,
  SKILLS,
  SKILL_DEFINITIONS,
  buildChatAnswer,
};
