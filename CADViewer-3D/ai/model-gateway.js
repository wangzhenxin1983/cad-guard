// CADAI 模块 —— AI 工程助手（审图解释、风险汇总、整改清单、技术要求解析、受控生成 Beta）V1.7.1
// 文字 → LLM（模型来源二选一）→ 几何 JSON → 插入编辑器
//   来源① WorkBuddy 模型：内置通道（免 API Key），经 @tencent-ai/workbuddy-cloud-sdk
//         （IIFE 全局 WorkBuddyCloud）调用云服务 LLM；stream:true 强制，SSE delta 累积成全文。
//         仅私有单文件/旧在线版可用；public-split 通过 CAD_PUBLIC_AI_MODE 强制回退「自定义 API / Ollama」。
//   来源② 自定义 API：OpenAI 兼容 /chat/completions（原有逻辑原样保留）。
//   2D：解析为 DXF 组码实体，插入 state.model（独立 AI_GEN 图层），复用全套 2D 编辑能力
//   3D：THREE.ExtrudeGeometry（轮廓挤出）+ 基本图元（box/cylinder/sphere/cone/torus），
//       经 CAD3D.ai.add() 加入现有 3D 场景（命名 AI_GEN_*），复用点选/变换/导出 GLB
// 设计约束：
//   - 不 eval 任何 LLM 代码，只接受白名单 schema 的 JSON；解析带容错（剥离围栏/尾逗号/字段纠正）
//   - 单文件原则：无运行时网络资源依赖；LLM 调用为用户主动触发的数据请求
//   - file:// 下 Origin=null 可能被部分服务商 CORS 拒绝，面板内已提示（不使用代理绕过）
'use strict';
(function(){
  if (window.CADAI) return;   // 防重复注入
  const MODULE_VERSION = window.CAD_APP_VERSION || '1.7.1';

  // ---------- 常量 ----------
  const LS = {
    base:  'cad3d_ai_baseurl',
    key:   'cad3d_ai_key',
    model: 'cad3d_ai_model',
    mode:  'cad3d_ai_mode',
    consent: 'cad3d_ai_consent',
    provider: 'cad3d_ai_provider',   // 模型来源：'wb' | 'custom'
    wbModel:  'cad3d_ai_wbmodel',    // WorkBuddy 通道选中的 model id
  };
  // WorkBuddy 内置模型通道（免密钥）。publishableKey 为公开值，允许内嵌源码；禁止写入日志。
  // ⚠️ 该通道依赖的在线域名 cad-editor.app.workbuddy.host 已于 2026-11-14 下线（404），WB 模型通道自此「彻底停用」：
  //    公开版（public-split）经 CAD_PUBLIC_AI_MODE='byok-only' 回退；桌面单文件版经 WB_CHANNEL_DISABLED 在运行时关闭该来源
  //    （默认 custom、来源按钮置灰显示「已下线」、loadWBModels / getRequestConfig 直接报错，不再触碰失效端点）。
  //    两个构建（build_online_split / build_single_all）均擦除失效域名与发布密钥。
  const WB_CFG = {
    endpoint:       'https://cad-editor.app.workbuddy.host',
    publishableKey: 'wbpk_REMOVED',
  };
  // 2026-11-14：WB 托管模型通道彻底停用（域名已下线）。所有构建一律关闭该来源，避免静默保留失效链接。
  const WB_CHANNEL_DISABLED = true;
  // V1.5.2 产品决策：在线版 WB 通道锁定平台指定模型，用户不可自选（自定义 API 通道不受影响）。
  // 生成直接使用锁定 id，不依赖模型目录是否成功加载；目录仅作状态展示。
  const WB_LOCKED_MODEL = 'hy3';                                   // 混元思考模型（目录 id，enabled，x0.00 积分）
  const WB_LOCKED_LABEL = 'Hy3（混元思考 · 平台指定）';
  // file:// 检测放在模块加载期（面板初始化即用，不依赖网络）
  const IS_FILE = (typeof location !== 'undefined') && location.protocol === 'file:';
  const BYOK_ONLY = window.CAD_PUBLIC_AI_MODE === 'byok-only';
  const TIMEOUT_MS   = 60000;   // LLM 请求超时
  const AI_LAYER     = 'AI_GEN';// 2D 生成内容独立图层
  const AI_LAYER_ACI = 3;       // 图层颜色（绿）
  const MAX_ENTITIES = 500;     // 2D 实体数量上限
  const MAX_POINTS   = 2000;    // 单条多段线点数上限
  const MAX_SOLIDS   = 20;      // 3D 实体数量上限
  const MAX_COORD    = 1e6;     // 坐标绝对值上限（防失控输出）
  const AI_HEX       = 0x4a9eff;// 3D 生成物颜色（与 UI accent 一致）

  // ---------- 系统提示词（2D / 3D 两套） ----------
  const SYS_2D = [
    '你是 CAD 二维绘图引擎。根据用户描述输出 2D 几何 JSON。',
    '必须只输出一个 JSON 对象，不要 markdown 代码块围栏、不要任何解释文字。格式：',
    '{"entities":[',
    ' {"type":"line","x1":0,"y1":0,"x2":100,"y2":0},',
    ' {"type":"circle","cx":50,"cy":0,"r":25},',
    ' {"type":"arc","cx":0,"cy":0,"r":30,"startAngle":0,"endAngle":90},',
    ' {"type":"polyline","points":[[0,0],[40,0],[40,30]],"closed":false},',
    ' {"type":"rect","x":0,"y":0,"w":100,"h":50},',
    ' {"type":"text","x":10,"y":60,"text":"标题","height":5}',
    ']}',
    '规则：',
    '1. 只允许上述 6 种 type；角度单位为度（0=+X 方向，逆时针为正），且 startAngle < endAngle。',
    '2. 坐标单位为图纸单位，Y 轴向上；图形围绕原点布置，总尺寸建议 10~1000。',
    '3. polyline 的 points 是 [x,y] 数组（至少 2 个点）；closed=true 表示闭合。',
    '4. 矩形用 rect（x,y 为左下角，w/h 为宽高），不要用 4 条 line 拼接。',
    '5. 文字高度 height 建议 3~8；文字内容不要包含反斜杠和花括号。',
    '示例：用户输入「一个 100×50 的矩形，右上角放一个半径 15 的圆」→',
    '{"entities":[{"type":"rect","x":0,"y":0,"w":100,"h":50},{"type":"circle","cx":85,"cy":50,"r":15}]}',
  ].join('\n');

  const SYS_3D = [
    '你是 3D 建模引擎。根据用户描述输出 3D 实体 JSON。',
    '必须只输出一个 JSON 对象，不要 markdown 代码块围栏、不要任何解释文字。格式：',
    '{"solids":[',
    ' {"op":"box","x":0,"y":0,"z":0,"w":100,"h":50,"d":80},',
    ' {"op":"cylinder","x":150,"y":0,"z":0,"r":25,"h":120},',
    ' {"op":"sphere","x":0,"y":0,"z":150,"r":30},',
    ' {"op":"cone","x":0,"y":0,"z":-150,"r":30,"h":60},',
    ' {"op":"extrude","profile":{"entities":[{"type":"polyline","points":[[0,0],[60,0],[60,40],[0,40]],"closed":true}]},"depth":20,"x":0,"y":60,"z":0}',
    ']}',
    '规则：',
    '1. 单位 mm，Y 轴向上。box 的 x/y/z 为最小角；cylinder/sphere/cone 的 x/z 为轴心、y 为底部高度。',
    '2. extrude：profile 是俯视封闭轮廓（轮廓中的 Y 坐标对应场景 Z 轴、X 对应 X 轴），',
    '   depth 为沿 +Y 向上的挤出厚度；x/y/z 为放置位置（y 为底面高度）。',
    '   profile 支持 polyline（建议 closed=true）、rect、circle。',
    '3. 本版本不做布尔运算：需要孔/槽时用多个实体摆放组合近似表达。',
    '4. 整体尺寸建议 10~500mm；solids 数量不超过 20 个。',
    '示例：用户输入「一个 80×80×30 的底板，中间立一根直径 20 高 60 的圆柱」→',
    '{"solids":[{"op":"box","x":-40,"y":0,"z":-40,"w":80,"h":30,"d":80},{"op":"cylinder","x":0,"y":30,"z":0,"r":10,"h":60}]}',
  ].join('\n');

  // 审图解读系统提示词（阶段 4：企业规范助手升级）
  // 加入知识库引用、工艺能力边界、通用建议显式标注三条铁则
  const SYS_REVIEW = [
    '你是资深机械图纸审图工程师 + 企业规范助手。用户给你两样东西：',
    '  1) 硬规则审查命中清单（JSON 数组），每条：{ level, rule, title, detail, ruleId }',
    '  2) 知识库上下文（JSON 数组，可能为空），每条：{ id, type, title, clause, content, applicableProcesses }',
    '请严格遵守以下三条铁则：',
    '',
    '【铁则 1 — 引用知识库来源】',
    '- 如果知识库上下文不为空，每条你给出的建议必须在句末标注来源：[来源: title#clause] 或 [来源: id]',
    '- 不要编造知识库条目；只引用用户提供的上下文里实际存在的条目',
    '- 优先引用 type="national"（国家标准）或 type="enterprise-design"/"enterprise-process"（企业规范），',
    '  历史案例和供应商能力作为补充参考',
    '',
    '【铁则 2 — 工艺能力边界】',
    '- 不得声称企业具备何种工艺能力；企业能力由规则引擎和工艺能力配置确定',
    '- 如果你看到知识库条目里有 "供应商能力" 类型条目，可以引用其参数，但仍须标注来源',
    '- 工艺风险评估须以硬规则命中为准，不得凭空制造"企业可能做不了 CNC"这类猜测',
    '',
    '【铁则 3 — 通用建议必须显式标注】',
    '- 如果知识库上下文为空（没有任何企业/标准依据），在 === 总评 === 段的开头必须写：',
    '  [通用建议，无企业/标准依据] 然后再写你的评估',
    '- 即使知识库有命中，如果某条具体建议找不到对应依据，该条建议末尾也须标 [通用建议]',
    '',
    '请按以下固定格式输出（纯文本，不要 markdown，每段用 === 分隔）：',
    '',
    '=== 总评 ===',
    '[可选：通用建议标注] + 一句话评估（10-20 字）。',
    '',
    '=== 工艺分类 ===',
    '按工艺维度分组汇总，没命中的工艺跳过。每组格式：',
    '[工艺类型]',
    '- 命中 X 条：逐条列出（title + 一句话建议 + 若有来源则标注）',
    '- 风险：高/中/低',
    '',
    '工艺类型候选：CNC 加工 / 钣金冲压 / 3D 打印(FDM) / 激光切割 / 通用规范',
    '',
    '=== 优先修复清单 ===',
    '最多 5 条，按影响优先级排序（error > warn > info）。每条格式：',
    '1. [level] rule(ruleId): title',
    '   建议：具体怎么改（要有数字） + [来源标注]',
    '',
    '=== 可加工性评分 ===',
    '工艺维度 + 总分（1-10）。评分须有依据，不得凭空给分。',
    '',
    '其他注意：',
    '- 某工艺完全没有命中 → 跳过该工艺，不要凭空编造',
    '- level="error" 必须进优先清单；level="warn" 根据严重程度选入；level="info" 一般不进优先清单',
    '- 输出格式严格按上述四段 === 分隔，方便前端渲染',
  ].join('\n');

  // 工程助手任务：默认只发送审图摘要；仅技术要求解析会额外发送可读文字。
  const ENGINEER_TASKS = {
    explain: {
      label: '解释当前问题',
      instruction: '解释当前审图命中的主要问题，说明后果、判断依据和具体修改建议，按严重程度排序。',
    },
    design: {
      label: '规范审查摘要',
      instruction: '汇总图纸规范性审查问题，按尺寸、公差、材料、技术要求、标题栏和视图表达分类，指出优先处理项。只解释规则命中、归纳问题、生成整改清单并引用标准依据；不得评价零件结构合理性、强度、功能或设计意图。',
    },
    process: {
      label: '可加工性摘要',
      instruction: '仅依据用户明确选择的加工工艺、材料与批量，结合企业工艺能力和确定性规则结果解释难度与成本驱动；未选择工艺时明确提示先确认加工方式，不得自动猜测工艺、不得把估算成本说成正式报价、不得在缺少数据时给出确定结论。',
    },
    rectification: {
      label: '生成整改清单',
      instruction: '把审图问题整理成可执行整改清单，每项包含编号、优先级、问题、依据、建议、关联规则和验收方法。',
    },
    requirements: {
      label: '解析技术要求',
      instruction: '从可读文字中提取材料、热处理、表面处理、未注公差、未注粗糙度、比例、数量和其他技术要求；保留原文并标记推断项。',
      includeTexts: true,
    },
    custom: {
      label: '自定义工程问答',
      instruction: '回答用户的机械设计或工艺审查问题，只依据提供的图纸上下文；信息不足时明确说明需要补充什么。',
    },
  };

  const SYS_ENGINEER = [
    '你是资深机械设计、制造工艺和图纸审查工程师。',
    '你会收到一个 JSON 对象，包含任务、图纸上下文、审图命中清单，必要时还包含可读文字。',
    '输出中文纯文本，不使用 markdown 表格，不使用代码围栏。使用清晰的小标题和编号，便于直接复制到报告。',
    '必须遵守：',
    '1. 只依据输入中存在的规则、问题、工艺选择和文字作答，不得编造图上不存在的尺寸、材料、公差或加工方式。',
    '2. 区分“已确认事实”“工程推断”“建议核实”，推断必须明确标注。',
    '3. 工艺相关结论只能使用 processes 中列出的工艺；processes 为空时只做通用图纸规范分析，并提醒用户先明确加工方式。',
    '4. 每条问题尽量引用 rule、title 和 detail；没有数值依据时不要虚构推荐值，应说明需要设计人员确认。',
    '5. 修改建议应可执行，说明改什么、为什么改、如何复核。',
    '6. 不得宣称图纸已通过认证或可无条件投产；最终结论必须由具备资质的人员确认。',
    '7. 对整改清单输出：编号、优先级、问题、规则依据、修改建议、验收方法。',
    '8. 对技术要求解析输出：字段、原文、结构化值、置信度（高/中/低）；无法确认的字段写“未识别”。',
    '9. 每条针对性建议必须尽量引用 issueId、ruleId 和 standardReference；没有对应问题时必须明确写“通用建议”。',
    '10. 结构化字段低于 0.70 置信度时必须标为“待人工确认”，不得作为确定性事实。',
    '11. 不要把图形实体、原始文件或未提供的图纸内容当作已读取事实。',
  ].join('\n');

  let assistantTask = 'explain';

  // ---------- 面板 UI ----------
  let ui = {};
  let busy = false;
  let lastRaw = '';
  let pendingResult = null;

  const PANEL_CSS = [
    '#aiPanel{position:fixed;top:52px;left:260px;width:330px;max-height:calc(100% - 120px);z-index:10001;',
    '  background:var(--panel,#22272e);border:1px solid var(--line,#3a414c);border-radius:10px;color:var(--txt,#e6e9ef);',
    '  font-size:13px;display:none;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}',
    '#aiPanel.show{display:flex}',
    '#aiPanelHd{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line,#3a414c);',
    '  font-weight:600;cursor:move;user-select:none;background:var(--panel2,#2b313a)}',
    '#aiPanelHd .aiVer{color:var(--muted,#9aa4b2);font-weight:400;font-size:11px}',
    '#aiPanelHd .aiSp{flex:1}',
    '#aiClose{background:none;border:none;color:var(--muted,#9aa4b2);font-size:16px;cursor:pointer;line-height:1;padding:2px 6px}',
    '#aiClose:hover{color:var(--danger,#ff5d5d)}',
    '#aiBody{overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
    '.aiModes{display:flex;gap:6px}',
    '.aiModes button{flex:1;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:6px;padding:5px 0;cursor:pointer;font-size:12.5px}',
    '.aiModes button.on{background:var(--accent,#4a9eff);border-color:var(--accent,#4a9eff);color:#06243f;font-weight:600}',
    '#aiAssistTools{display:block}',
    '.aiTaskGrid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:4px 0}',
    '.aiTask{background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);border-radius:6px;padding:7px 6px;cursor:pointer;font-size:11.5px;text-align:left}',
    '.aiTask:hover{border-color:var(--accent,#4a9eff);color:#fff}',
    '.aiTask.primary,#aiTaskCustom{grid-column:1/-1;background:rgba(74,158,255,.12);border-color:rgba(74,158,255,.55);font-weight:600}',
    '.aiRow label.aiCheck{width:auto;flex:1;display:flex;align-items:flex-start;gap:4px;line-height:1.45}',
    '.aiContext{font-size:11px;line-height:1.55;color:var(--muted,#9aa4b2);background:rgba(128,128,128,.07);border-radius:6px;padding:6px 8px;word-break:break-all}',
    '#aiAdviceWrap{display:none;border:1px solid rgba(61,220,132,.38);background:rgba(61,220,132,.07);border-radius:7px;padding:8px}',
    '#aiAdviceWrap.show{display:block}',
    '#aiAdviceTitle{font-weight:600;color:#8be6b2;margin-bottom:5px}',
    '#aiAdvice{white-space:pre-wrap;line-height:1.65;font-size:12px;max-height:300px;overflow:auto;user-select:text}',
    '#aiCopy{background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);color:var(--txt,#e6e9ef);border-radius:5px;padding:4px 10px;cursor:pointer;font-size:11.5px}',
    '.aiRow{display:flex;align-items:center;gap:6px;margin:4px 0}',
    '.aiRow label{width:62px;color:var(--muted,#9aa4b2);flex:none;font-size:12px}',
    '.aiRow input{flex:1;min-width:0;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:5px;padding:4px 6px;font-size:12px}',
    '#aiPrompt{width:100%;box-sizing:border-box;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);',
    '  border:1px solid var(--line,#3a414c);border-radius:6px;padding:6px;font-size:12.5px;resize:vertical;min-height:64px;font-family:inherit}',
    '.aiBtnRow{display:flex;align-items:center;gap:10px}',
    '#aiGen{background:var(--accent,#4a9eff);color:#06243f;border:none;border-radius:6px;padding:7px 18px;',
    '  font-weight:600;cursor:pointer;font-size:13px}',
    '#aiGen:disabled{opacity:.45;cursor:not-allowed}',
    '#aiBusy{color:var(--muted,#9aa4b2);font-size:12px}',
    '#aiStatus{font-size:12px;line-height:1.55;word-break:break-all;display:none;border-radius:6px;padding:6px 8px}',
    '#aiStatus.ok{display:block;color:var(--ok,#3ddc84);border:1px solid rgba(61,220,132,.35)}',
    '#aiStatus.err{display:block;color:var(--danger,#ff5d5d);border:1px solid rgba(255,93,93,.35)}',
    '#aiRawWrap{font-size:12px}',
    '#aiRawWrap summary{cursor:pointer;color:var(--muted,#9aa4b2)}',
    '#aiRaw{max-height:150px;overflow:auto;background:#000;border:1px solid var(--line,#3a414c);border-radius:6px;',
    '  padding:8px;color:#9fe6a0;font-family:ui-monospace,Consolas,monospace;font-size:11px;white-space:pre-wrap;word-break:break-all;margin:6px 0 0}',
    '.aiHelp{color:var(--muted,#9aa4b2);font-size:11px;line-height:1.7;border-top:1px solid var(--line,#3a414c);padding-top:8px}',
    '.aiHelp b{color:var(--txt,#e6e9ef)}',
    '.aiSrcBtns{display:flex;gap:6px;flex:1}',
    '.aiSrcBtns button{flex:1;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:6px;padding:4px 0;cursor:pointer;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.aiSrcBtns button.on{background:var(--accent,#4a9eff);border-color:var(--accent,#4a9eff);color:#06243f;font-weight:600}',
    '.aiSrcBtns button:disabled{opacity:.45;cursor:not-allowed}',
    '#aiWbModel{flex:1;min-width:0;background:var(--panel2,#2b313a);color:var(--txt,#e6e9ef);border:1px solid var(--line,#3a414c);',
    '  border-radius:5px;padding:4px 6px;font-size:12px}',
    '#aiWbModel:disabled{opacity:.5}',
    '#aiWbRefresh{flex:none;background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);color:var(--txt,#e6e9ef);',
    '  border-radius:5px;padding:4px 8px;cursor:pointer;font-size:12px}',
    '#aiWbRefresh:hover{border-color:var(--accent,#4a9eff)}',
    '#aiWbState{font-size:11.5px;color:var(--muted,#9aa4b2);line-height:1.5;margin:2px 0 0 68px;word-break:break-all}',
    '#aiPreview{display:none;border:1px solid rgba(74,158,255,.45);background:rgba(74,158,255,.08);border-radius:7px;padding:8px}',
    '#aiPreview.show{display:block}',
    '#aiPreviewTitle{font-weight:600;color:#9cc8ff;margin-bottom:4px}',
    '#aiPreviewMeta{font-size:11.5px;color:var(--muted,#9aa4b2);line-height:1.55;margin-bottom:7px;white-space:pre-wrap}',
    '#aiApply,#aiDiscard{border-radius:5px;padding:4px 12px;cursor:pointer;font-size:12px}',
    '#aiApply{background:var(--accent,#4a9eff);border:1px solid var(--accent,#4a9eff);color:#06243f;font-weight:600}',
    '#aiDiscard{background:var(--panel2,#2b313a);border:1px solid var(--line,#3a414c);color:var(--txt,#e6e9ef)}',
  ].join('\n');

  function buildUI(){
    if (document.getElementById('aiPanel')) return;
    // 工具栏按钮（追加到工具栏末尾的独立分组）
    const bar = document.getElementById('toolbar');
    if (bar){
      const grp = document.createElement('div');
      grp.className = 'grp';
      const btn = document.createElement('button');
      btn.className = 'tb';
      btn.id = 'btnAI';
      btn.title = 'AI 工程助手：解释审图问题、汇总设计/工艺风险、生成整改清单、解析技术要求；几何生成标记为 Beta';
      btn.textContent = '✨ AI 工程助手';
      btn.onclick = togglePanel;
      grp.appendChild(btn);
      bar.appendChild(grp);
    }
    // 浮动面板
    const st = document.createElement('style');
    st.textContent = PANEL_CSS;
    document.head.appendChild(st);
    const panel = document.createElement('div');
    panel.id = 'aiPanel';
    panel.innerHTML =
      '<div id="aiPanelHd"><span>✨ AI 工程助手</span><span class="aiVer">V' + MODULE_VERSION + '</span><span class="aiSp"></span><button id="aiClose" title="关闭">✕</button></div>'
      + '<div id="aiBody">'
      +  '<div class="aiModes"><button id="aiModeAssist" class="on">工程助手</button><button id="aiMode2d">草图生成 Beta</button><button id="aiMode3d">3D 生成 Beta</button></div>'
      +  '<div id="aiAssistTools">'
      +   '<div class="aiTaskGrid">'
      +    '<button type="button" class="aiTask primary" id="aiTaskExplain">解释当前问题</button>'
      +    '<button type="button" class="aiTask" id="aiTaskDesign">规范审查摘要</button>'
      +    '<button type="button" class="aiTask" id="aiTaskProcess">工艺风险摘要</button>'
      +    '<button type="button" class="aiTask" id="aiTaskList">生成整改清单</button>'
      +    '<button type="button" class="aiTask" id="aiTaskRequirements">解析技术要求和标题栏</button>'
      +    '<button type="button" class="aiTask" id="aiTaskCustom">自定义问题</button>'
      +   '</div>'
      +   '<div class="aiContext" id="aiContextState">上下文：尚未读取图纸</div>'
      +  '</div>'
      +  '<div class="aiRow"><label>模型来源</label><div class="aiSrcBtns">'
      +   '<button type="button" id="aiSrcWb" title="WorkBuddy 内置模型通道：免 API Key，仅在线版可用">WorkBuddy 模型</button>'
      +   '<button type="button" id="aiSrcCustom" title="自定义 OpenAI 兼容端点（Base URL / API Key / 模型名）">自定义 API</button>'
      +  '</div></div>'
      +  '<div id="aiWbCfg" style="display:none">'
      +   '<div class="aiRow"><label>模型</label><select id="aiWbModel" spellcheck="false"></select><button type="button" id="aiWbRefresh" title="重新拉取模型目录">↻</button></div>'
      +   '<div id="aiWbState"></div>'
      +  '</div>'
      +  '<div id="aiCustomCfg">'
      +   '<div class="aiRow"><label>Base URL</label><input id="aiBase" placeholder="https://api.deepseek.com/v1" spellcheck="false"></div>'
      +   '<div class="aiRow"><label>API Key</label><input id="aiKey" type="password" placeholder="sk-..." spellcheck="false" autocomplete="off"></div>'
      +   '<div class="aiRow"><label></label><label class="aiCheck" style="font-weight:normal;font-size:12px"><input type="checkbox" id="aiKeySession" checked> 仅本次会话保存 Key（推荐，不写 localStorage）</label></div>'
      +   '<div class="aiRow"><label>模型名</label><input id="aiModel" placeholder="deepseek-chat" spellcheck="false"></div>'
      +  '</div>'
      +   '<label class="aiHelp" style="border:0;padding:2px 0"><input type="checkbox" id="aiConsent"> 我明确同意将当前审图摘要、所选工艺及必要时最多 200 条可读文字发送到所选模型服务（不发送图形实体或原始文件）</label>'
      +  '<textarea id="aiPrompt" placeholder="可直接提问，如：当前最优先修改哪三项？"></textarea>'
      +  '<div class="aiBtnRow"><button id="aiGen">生成建议</button><span id="aiBusy" style="display:none">⏳ 正在请求模型…</span></div>'
      +  '<div id="aiStatus"></div>'
      +  '<div id="aiAdviceWrap"><div id="aiAdviceTitle">工程建议</div><div id="aiAdvice"></div><div class="aiBtnRow" style="margin-top:7px"><button type="button" id="aiCopy">复制建议</button></div></div>'
      +  '<div id="aiPreview"><div id="aiPreviewTitle">生成预览</div><div id="aiPreviewMeta"></div><div class="aiBtnRow"><button id="aiApply">插入</button><button id="aiDiscard">放弃</button></div></div>'
      +  '<details id="aiRawWrap" style="display:none"><summary>LLM 原始返回（调试用）</summary><pre id="aiRaw"></pre></details>'
      +  '<div class="aiHelp" id="aiAssistHelp">'
      +   '<b>工程助手</b>：优先解释审图问题和生成整改建议。默认只发送当前审图命中摘要、所选工艺和文件名称；'
      +   '“解析技术要求和标题栏”会额外发送最多 200 条可读文字，不发送图形实体和原始文件。<br>'
      +   '<b>工艺边界</b>：AI 只使用你在审图侧栏明确勾选的加工方式；未选择时只进行通用图纸规范分析。<br>'
      +   '<b>责任边界</b>：AI 输出用于辅助审查，不能替代设计、工艺和授权人员的最终确认。'
      +  '</div>'
      +  '<div class="aiHelp" id="aiGeometryHelp" style="display:none">'
      +   '<b>受控生成（Beta）</b>：草图仅支持基础 2D 几何；3D 为基本体与轮廓挤出，不支持真实布尔运算和完整工程特征，不应作为量产模型的唯一来源。'
      +   '2D 结果进入 <b>AI_GEN</b> 图层，3D 结果命名为 AI_GEN_*，均需预览后确认。<br>'
      +   '3D 模式生成实体加入 3D 场景（命名 AI_GEN_*），可 点选/变换/改色/导出 GLB。Ctrl+Enter 快速生成。<br>'
      +   '<b>WorkBuddy 模型</b>：内置通道，免 API Key，在线版锁定平台指定模型 <b>Hy3（混元思考）</b>，无需选择配置，生成走流式返回。'
      +   '仅<b>在线版</b>（cad-editor.app.workbuddy.host）可用——本地 file:// 打开时此选项置灰（服务端按来源域名校验）。'
      +   '选择即表示知悉提示词会发送至 WorkBuddy 云服务。<br>'
      +   '<b>配置</b>：Base URL 和模型名保存在本机；API Key 默认只保存在 sessionStorage，关闭页面即清除。取消勾选「仅本次会话」才会明文写入 localStorage。接口仅允许 HTTPS 或 localhost，发送前必须勾选数据确认。支持任意 OpenAI 兼容端点'
      +   '（DeepSeek / 通义 / Kimi / 本地 Ollama 等）。<br>'
      +   '<b>CORS 提示</b>：本页为 file:// 本地打开，请求第三方 API 时 Origin 为 null，部分服务商可能拒绝。'
      +   '若报 CORS / Failed to fetch 错误：请换支持 CORS 的服务商，或改用本地 Ollama'
      +   '（启动前设置环境变量 <b>OLLAMA_ORIGINS=*</b>，Base URL 填 <b>http://localhost:11434/v1</b>）。'
      +  '</div>'
      + '</div>';
    document.body.appendChild(panel);
    ui = {
      panel, btn: document.getElementById('btnAI'),
      mAssist: document.getElementById('aiModeAssist'),
      m2d: document.getElementById('aiMode2d'), m3d: document.getElementById('aiMode3d'),
      assistTools: document.getElementById('aiAssistTools'), contextState: document.getElementById('aiContextState'),
      taskExplain: document.getElementById('aiTaskExplain'), taskDesign: document.getElementById('aiTaskDesign'),
      taskProcess: document.getElementById('aiTaskProcess'), taskList: document.getElementById('aiTaskList'),
      taskRequirements: document.getElementById('aiTaskRequirements'), taskCustom: document.getElementById('aiTaskCustom'),
      adviceWrap: document.getElementById('aiAdviceWrap'), adviceTitle: document.getElementById('aiAdviceTitle'),
      advice: document.getElementById('aiAdvice'), copy: document.getElementById('aiCopy'),
      assistHelp: document.getElementById('aiAssistHelp'), geometryHelp: document.getElementById('aiGeometryHelp'),
      srcWb: document.getElementById('aiSrcWb'), srcCustom: document.getElementById('aiSrcCustom'),
      wbCfg: document.getElementById('aiWbCfg'), customCfg: document.getElementById('aiCustomCfg'),
      wbModel: document.getElementById('aiWbModel'), wbRefresh: document.getElementById('aiWbRefresh'),
      wbState: document.getElementById('aiWbState'),
      base: document.getElementById('aiBase'), key: document.getElementById('aiKey'),
      model: document.getElementById('aiModel'), prompt: document.getElementById('aiPrompt'),
      gen: document.getElementById('aiGen'), busy: document.getElementById('aiBusy'),
      status: document.getElementById('aiStatus'),
      rawWrap: document.getElementById('aiRawWrap'), raw: document.getElementById('aiRaw'),
      keySess: document.getElementById('aiKeySession'), consent: document.getElementById('aiConsent'),
      preview: document.getElementById('aiPreview'), previewTitle: document.getElementById('aiPreviewTitle'),
      previewMeta: document.getElementById('aiPreviewMeta'), apply: document.getElementById('aiApply'), discard: document.getElementById('aiDiscard'),
      close: document.getElementById('aiClose'), hd: document.getElementById('aiPanelHd'),
    };
    if (BYOK_ONLY){
      if (ui.srcWb){ ui.srcWb.style.display = 'none'; ui.srcWb.disabled = true; }
      if (ui.wbCfg) ui.wbCfg.style.display = 'none';
      ui.srcCustom.textContent = '自定义 API / 本地 Ollama';
      ui.customCfg.insertAdjacentHTML('afterbegin', '<div class="aiHelp" id="aiPublicAiState" style="border-color:#31506f">平台 AI 未公开提供；请使用自定义 OpenAI 兼容 API 或本地 Ollama。</div>');
      if (ui.geometryHelp){
        ui.geometryHelp.innerHTML = ui.geometryHelp.innerHTML.replace(/<b>WorkBuddy 模型<\/b>[\s\S]*?<br>/, '<b>公开版 AI</b>：平台 AI 未公开提供，请使用自定义 OpenAI 兼容 API 或本地 Ollama；发送前必须勾选数据确认。<br>');
      }
    }
    // 旧版明文 Key 仅一次性迁移到 sessionStorage；用户主动取消「仅本次会话」后持久化保存的 Key 不再被清空
    const KEY_MIGRATED = 'cad3d_ai_key_migrated_v1';
    const storedLocalKey = localStorage.getItem(LS.key) || '';
    if (storedLocalKey && !localStorage.getItem(KEY_MIGRATED)){
      if (!sessionStorage.getItem(LS.key)) sessionStorage.setItem(LS.key, storedLocalKey);
      localStorage.removeItem(LS.key);
    }
    try { localStorage.setItem(KEY_MIGRATED, '1'); } catch(_e){}
    const persistedKey = localStorage.getItem(LS.key) || '';
    ui.base.value  = localStorage.getItem(LS.base)  || '';
    ui.key.value   = sessionStorage.getItem(LS.key) || persistedKey;
    ui.keySess.checked = !persistedKey;
    localStorage.removeItem(LS.consent);  // 清理旧版持久化确认
    ui.consent.checked = sessionStorage.getItem(LS.consent) === '1';  // 默认关闭，仅当前浏览器会话有效
    ui.model.value = localStorage.getItem(LS.model) || '';
    // file:// 降级：WorkBuddy 选项置灰并标注（服务端按来源域名校验，本地 file:// 打不开此通道），
    // 自动选中「自定义 API」。检测在面板初始化完成，不依赖网络。
    if ((IS_FILE || WB_CHANNEL_DISABLED) && ui.srcWb){
      ui.srcWb.disabled = true;
      ui.srcWb.textContent = 'WorkBuddy 模型（已下线）';
      ui.srcWb.title = WB_CHANNEL_DISABLED
        ? 'WorkBuddy 内置模型通道已于 2026-11-14 停用（已下线），请使用自定义 API 或本地 Ollama'
        : 'WorkBuddy 内置模型通道需要在线环境：请从在线版打开使用（服务端按来源域名校验，本地 file:// 无法访问此通道）';
    }
    // 模型来源：file:// 强制「自定义 API」；否则恢复上次选择，默认「WorkBuddy 模型」
    // （初始化阶段不拉模型目录，懒加载：面板打开或用户切换来源时才发起）
    setProvider(effectiveProvider(), false);
    setMode(localStorage.getItem(LS.mode) || 'assist', false);
    // 事件
    ui.base.onchange  = () => localStorage.setItem(LS.base,  ui.base.value.trim());
    ui.key.onchange   = () => {
      const v = ui.key.value.trim();
      if (ui.keySess.checked){ sessionStorage.setItem(LS.key, v); localStorage.removeItem(LS.key); }
      else { localStorage.setItem(LS.key, v); sessionStorage.removeItem(LS.key); }
    };
    ui.keySess.onchange = () => { ui.key.dispatchEvent(new Event('change')); };
    ui.consent.onchange = () => { if (ui.consent.checked) sessionStorage.setItem(LS.consent, '1'); else sessionStorage.removeItem(LS.consent); };  // 显式 Opt-in，仅当前会话有效
    ui.model.onchange = () => localStorage.setItem(LS.model, ui.model.value.trim());
    ui.srcWb.onclick = () => { setProvider('wb', true); };
    ui.srcCustom.onclick = () => { setProvider('custom', true); };
    ui.wbRefresh.onclick = () => { wbModelsLoaded = false; loadWBModels(); };
    ui.wbModel.onchange = () => {
      // V1.5.2 锁定：select 已禁用且恒为平台指定模型；防御性兜底，任何变更都写回锁定值
      if (ui.wbModel.value !== WB_LOCKED_MODEL) ui.wbModel.value = WB_LOCKED_MODEL;
      localStorage.setItem(LS.wbModel, WB_LOCKED_MODEL);
    };
    ui.mAssist.onclick = () => setMode('assist', true);
    ui.m2d.onclick = () => setMode('2d', true);
    ui.m3d.onclick = () => setMode('3d', true);
    ui.taskExplain.onclick = () => runEngineeringTask('explain');
    ui.taskDesign.onclick = () => runEngineeringTask('design');
    ui.taskProcess.onclick = () => runEngineeringTask('process');
    ui.taskList.onclick = () => runEngineeringTask('rectification');
    ui.taskRequirements.onclick = () => runEngineeringTask('requirements');
    ui.taskCustom.onclick = () => runEngineeringTask('custom');
    ui.copy.onclick = () => copyAdvice();
    ui.close.onclick = closePanel;
    ui.gen.onclick = () => { generate(); };
    ui.apply.onclick = () => { applyPending(); };
    ui.discard.onclick = () => { clearPending(); setStatus('已放弃生成结果', ''); };
    ui.prompt.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter'){ e.preventDefault(); generate(); }
    });
    // 面板拖动（标题栏，排除关闭按钮）
    let drag = null;
    ui.hd.addEventListener('pointerdown', e => {
      if (e.target === ui.close || e.target.closest('#aiClose')) return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      panel.style.right = 'auto';
      ui.hd.setPointerCapture(e.pointerId);
    });
    ui.hd.addEventListener('pointermove', e => {
      if (!drag) return;
      const x = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - drag.dx));
      const y = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy));
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
    });
    ui.hd.addEventListener('pointerup', () => { drag = null; });
  }

  function setMode(m, save){
    m = (m === '2d' || m === '3d') ? m : 'assist';
    if (pendingResult && pendingResult.kind !== m) clearPending();
    mode = m;
    ui.mAssist.classList.toggle('on', m === 'assist');
    ui.m2d.classList.toggle('on', m === '2d');
    ui.m3d.classList.toggle('on', m === '3d');
    ui.assistTools.style.display = (m === 'assist') ? 'block' : 'none';
    ui.assistHelp.style.display = (m === 'assist') ? 'block' : 'none';
    ui.geometryHelp.style.display = (m === 'assist') ? 'none' : 'block';
    ui.gen.textContent = m === 'assist' ? '生成建议' : (m === '2d' ? '生成草图' : '生成模型');
    ui.prompt.placeholder = (m === 'assist')
      ? '可直接提问，如：当前最优先修改哪三项？'
      : (m === '2d'
        ? '描述要绘制的图形，如：画一个 100×50 的矩形，右上角放一个半径 15 的圆'
        : '描述要建模的形体，如：一个 80×80×30 的底板，中间立一根直径 20 高 60 的圆柱');
    if (m !== 'assist') ui.adviceWrap.classList.remove('show');
    refreshContextState();
    if (save) localStorage.setItem(LS.mode, m);
  }
  let mode = 'assist';

  // ---------- 模型来源（WorkBuddy 模型 / 自定义 API） ----------
  let provider = 'custom';
  // 实际生效的来源：file:// 与 public-split 一律 custom；私有在线版才允许 wb。
  function effectiveProvider(){
    if (IS_FILE || BYOK_ONLY || WB_CHANNEL_DISABLED) return 'custom';
    return localStorage.getItem(LS.provider) === 'custom' ? 'custom' : 'wb';
  }
  function setProvider(p, save){
    if (IS_FILE || BYOK_ONLY || WB_CHANNEL_DISABLED) p = 'custom';
    provider = (p === 'wb') ? 'wb' : 'custom';
    if (ui.srcWb){
      ui.srcWb.classList.toggle('on', provider === 'wb');
      ui.srcCustom.classList.toggle('on', provider === 'custom');
      ui.wbCfg.style.display = provider === 'wb' ? 'block' : 'none';
      ui.customCfg.style.display = provider === 'custom' ? 'block' : 'none';
    }
    if (save) localStorage.setItem(LS.provider, provider);
    // V1.5.2 锁定：切到 WB 来源即渲染锁定模型（不等目录返回），目录随后只更新状态文案
    if (provider === 'wb' && ui.wbModel && !ui.wbModel.options.length) fillWBModels();
    // 懒初始化：用户主动选择 WorkBuddy 来源时才拉模型目录
    if (provider === 'wb' && save && !wbModelsLoaded) loadWBModels();
  }

  function openPanel(){
    buildUI();
    ui.panel.classList.add('show');
    refreshContextState();
    if (provider === 'wb' && ui.wbModel && !ui.wbModel.options.length) fillWBModels();
    if (provider === 'wb' && !wbModelsLoaded && !IS_FILE) loadWBModels();
    ui.prompt.focus();
  }
  function closePanel(){ if (ui.panel) ui.panel.classList.remove('show'); }
  function togglePanel(){
    buildUI();
    if (ui.panel.classList.contains('show')) closePanel(); else openPanel();
  }

  function setStatus(msg, kind){
    if (!ui.status) return;
    ui.status.textContent = msg;
    ui.status.className = kind || '';
  }
  function setBusy(on, text){
    busy = on;
    if (ui.gen) ui.gen.disabled = on;
    if (ui.taskExplain) [ui.taskExplain, ui.taskDesign, ui.taskProcess, ui.taskList, ui.taskRequirements, ui.taskCustom].forEach(b => { b.disabled = on; });
    if (ui.busy){ ui.busy.style.display = on ? 'inline' : 'none'; if (text) ui.busy.textContent = text; }
  }
  function showRaw(text){
    lastRaw = String(text == null ? '' : text);
    if (!ui.rawWrap) return;
    ui.raw.textContent = lastRaw;
    ui.rawWrap.style.display = 'block';
    ui.rawWrap.open = false;
  }


  function clipText(v, max){
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function refreshContextState(){
    if (!ui.contextState) return;
    const rv = window.CADReview;
    let issues = [];
    let procs = [];
    let summary = '';
    try{ issues = rv && rv.getIssues ? (rv.getIssues() || []) : []; }catch(_e){}
    try{ procs = rv && rv.getProcesses ? (rv.getProcesses() || []) : []; }catch(_e){}
    try{ summary = rv && rv.processSummary ? rv.processSummary() : ''; }catch(_e){}
    const c3d = window.CAD3D;
    const f3d = (c3d && c3d.isActive && c3d.isActive() && c3d.getFileName) ? c3d.getFileName() : '';
    const fileName = f3d || ((typeof state !== 'undefined' && state.fileName) ? state.fileName : '未打开文件');
    const ran = rv && rv.hasRun ? rv.hasRun() : issues.length > 0;
    ui.contextState.textContent = '上下文：' + fileName + ' · ' + (ran ? ('已运行审图，' + issues.length + ' 条命中') : '尚未运行审图，点击任务时自动执行')
      + ' · 工艺：' + (summary || (procs.length ? procs.join('、') : '未选择（仅通用规范）'));
  }

  function evidenceConfidence(v){
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function compactStructuredFields(fields){
    const out = [];
    for (const [field, arr] of Object.entries(fields || {})){
      for (const item of (arr || []).slice(0, 3)){
        out.push({
          field,
          value: clipText(item.value, 300),
          raw: clipText(item.raw, 300),
          source: item.source || '',
          confidence: evidenceConfidence(item.confidence),
          confirmation: Number(item.confidence) >= 0.7 ? 'candidate' : 'needs-human-confirmation',
        });
      }
      if (out.length >= 80) break;
    }
    return out.slice(0, 80);
  }

  function compactTechReq(tech){
    tech = tech || {};
    return {
      header: tech.header ? clipText(tech.header.text || tech.header, 300) : '',
      confidence: evidenceConfidence(tech.confidence),
      items: (tech.items || []).slice(0, 60).map(item => ({
        no: clipText(item.no, 20),
        content: clipText(item.content || item.text, 500),
        confidence: evidenceConfidence(tech.confidence),
      })),
    };
  }

  function buildEngineeringContext(taskId){
    const rv = window.CADReview;
    const task = ENGINEER_TASKS[taskId] || ENGINEER_TASKS.custom;
    const has2D = typeof state !== 'undefined' && state.model && state.model.entities && state.model.entities.length;
    const has3D = !!(window.CAD3D && window.CAD3D.isActive && window.CAD3D.isActive());
    if (rv && rv.run && rv.hasRun && !rv.hasRun() && (has2D || has3D)){
      try{ rv.run(); }catch(_e){}
    }
    let issues = [];
    let processes = [];
    let processSummary = '';
    try{ issues = rv && rv.getIssues ? (rv.getIssues() || []) : []; }catch(_e){}
    try{ processes = rv && rv.getProcesses ? (rv.getProcesses() || []) : []; }catch(_e){}
    try{ processSummary = rv && rv.processSummary ? rv.processSummary() : ''; }catch(_e){}
    let readableTexts = [];
    let structuredFields = [];
    let techReqSections = { header: '', confidence: null, items: [] };
    if (task.includeTexts && rv){
      try{ if (rv.getTextSnapshot) readableTexts = rv.getTextSnapshot(200); }catch(_e){}
      try{ if (rv.getStructuredFields) structuredFields = compactStructuredFields(rv.getStructuredFields()); }catch(_e){}
      try{ if (rv.getTechReqSections) techReqSections = compactTechReq(rv.getTechReqSections()); }catch(_e){}
    }
    const entityCount = (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0;
    return {
      task: { id: taskId, label: task.label, instruction: task.instruction },
      drawing: {
        fileName: clipText((has3D && window.CAD3D && window.CAD3D.getFileName && window.CAD3D.getFileName()) || ((typeof state !== 'undefined' && state.fileName) ? state.fileName : ''), 200),
        entityCount,
        has2D: !!has2D,
        has3D: !!has3D,
        editLayer: AI_LAYER,
      },
      processes,
      processSummary: processSummary || (processes.length ? processes.join('、') : '未选择加工工艺（仅通用图纸规范）'),
      evidenceSchemaVersion: 2,
      reviewIssues: (issues || []).slice(0, 80).map(i => ({
        issueId: clipText(i.issueId, 40),
        ruleId: clipText(i.ruleId, 20),
        level: i.level || '',
        severity: i.severity || '',
        category: i.category || '',
        rule: clipText(i.rule, 80),
        title: clipText(i.title, 240),
        detail: clipText(i.detail, 600),
        standardReference: clipText(i.standardReference, 200),
        processScope: Array.isArray(i.processScope) ? i.processScope.slice(0, 10) : [],
        evidenceRequired: Array.isArray(i.evidenceRequired) ? i.evidenceRequired.slice(0, 10) : [],
        confidence: Number.isFinite(Number(i.confidence)) ? Number(i.confidence) : null,
        disposition: i.disposition || 'open',
        dispositionReason: clipText(i.dispositionReason, 120),
      })),
      readableTexts,
      structuredFields,
      techReqSections,
      privacy: task.includeTexts
        ? '发送审图摘要、最多 200 条可读文字、结构化标题栏字段和技术要求条目；不发送图形实体或原始文件。'
        : '发送审图证据链和工艺上下文；不发送图形实体、全文文字或原始文件。',
    };
  }

  function showAdvice(text, taskId){
    const task = ENGINEER_TASKS[taskId] || ENGINEER_TASKS.custom;
    ui.adviceTitle.textContent = task.label + ' · AI 工程助手';
    ui.advice.textContent = String(text || '');
    ui.adviceWrap.classList.add('show');
    ui.advice.scrollTop = 0;
  }

  function copyAdvice(){
    const text = ui.advice ? ui.advice.textContent : '';
    if (!text) return;
    const done = () => setStatus('✓ 建议已复制', 'ok');
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(done).catch(() => {
        try{
          const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
          document.execCommand('copy'); ta.remove(); done();
        }catch(_e){ setStatus('复制失败，请手动选择建议文字', 'err'); }
      });
    } else {
      try{
        const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove(); done();
      }catch(_e){ setStatus('复制失败，请手动选择建议文字', 'err'); }
    }
  }

  async function callConfiguredLLM(cfg, systemPrompt, userPrompt){
    if (cfg.provider === 'wb'){
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      try{
        return await callWbLLM(cfg.model, systemPrompt, userPrompt, ctrl.signal);
      }catch(e){
        throw new Error(wbErrorText(e));
      }finally{
        clearTimeout(timer);
      }
    }
    return await callLLM(cfg, systemPrompt, userPrompt);
  }

  function runEngineeringTask(taskId){
    assistantTask = taskId;
    if (taskId === 'custom'){
      setMode('assist', true);
      ui.prompt.focus();
      setStatus('请输入要咨询的工程问题', '');
      return;
    }
    generateAdvice(taskId);
  }

  async function generateAdvice(taskId){
    if (busy) return;
    buildUI();
    taskId = ENGINEER_TASKS[taskId] ? taskId : 'custom';
    const task = ENGINEER_TASKS[taskId];
    const customPrompt = ui.prompt.value.trim();
    if (taskId === 'custom' && !customPrompt){ setStatus('请输入要咨询的工程问题', 'err'); return; }
    let cfg;
    try{ cfg = readConfig(); }
    catch(e){ setStatus(e.message, 'err'); return; }
    const context = buildEngineeringContext(taskId);
    refreshContextState();
    const payload = Object.assign({}, context, { question: taskId === 'custom' ? customPrompt : '' });
    setBusy(true, '⏳ 正在分析审图上下文…');
    setStatus('正在请求 ' + cfg.model + ' …', '');
    try{
      const raw = await callConfiguredLLM(cfg, SYS_ENGINEER, JSON.stringify(payload));
      showRaw(raw);
      showAdvice(raw, taskId);
      setStatus('✓ 已生成「' + task.label + '」，请人工复核后使用', 'ok');
    }catch(e){
      setStatus('✗ ' + (e && e.message ? e.message : String(e)), 'err');
    }finally{
      setBusy(false, '⏳ 正在分析审图上下文…');
      refreshContextState();
    }
  }

  // ---------- 配置 ----------
  // 返回 { provider:'wb', model } 或 { provider:'custom', url, apiKey, model }
  function readConfig(){
    buildUI();
    if (!ui.consent.checked) throw new Error('请先勾选数据发送确认');
    if (provider === 'wb'){
      if (IS_FILE) throw new Error('WorkBuddy 模型仅在线版可用：请从 cad-editor.app.workbuddy.host 打开后使用');
      if (WB_CHANNEL_DISABLED) throw new Error('WorkBuddy 模型通道已于 2026-11-14 停用（已下线），请使用自定义 API 或本地 Ollama');
      // V1.5.2 锁定：固定平台指定模型，不依赖模型目录加载状态
      return { provider: 'wb', model: WB_LOCKED_MODEL };
    }
    const baseUrl = (ui.base.value || '').trim();
    const apiKey  = (ui.key.value  || '').trim();
    const model   = (ui.model.value|| '').trim();
    if (!baseUrl)  throw new Error('请先填写 API Base URL（如 https://api.deepseek.com/v1）');
    if (!model)    throw new Error('请先填写模型名（如 deepseek-chat）');
    let url = baseUrl.replace(/\/+$/, '');
    if (!/\/chat\/completions$/.test(url)) url += '/chat/completions';
    let parsed;
    try { parsed = new URL(url); } catch(_e){ throw new Error('Base URL 格式不正确'); }
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(parsed.hostname);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)){
      throw new Error('仅允许 HTTPS 接口；本地 Ollama 可使用 http://localhost 或 http://127.0.0.1');
    }
    if (parsed.username || parsed.password) throw new Error('Base URL 不能包含用户名或密码');
    return { provider: 'custom', url, apiKey, model };
  }

  // ---------- LLM 调用（OpenAI 兼容 chat/completions） ----------
  async function callLLM(cfg, systemPrompt, userPrompt){
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try{
      res = await fetch(cfg.url, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' },
          cfg.apiKey ? { 'Authorization': 'Bearer ' + cfg.apiKey } : {}),
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user',   content: userPrompt },
          ],
          temperature: 0.2,
          stream: false,
        }),
        signal: ctrl.signal,
      });
    }catch(e){
      if (e && e.name === 'AbortError') throw new Error('请求超时（' + (TIMEOUT_MS/1000) + ' 秒），已取消。可检查网络或换用更快的模型');
      throw new Error('网络请求失败（Failed to fetch）：file:// 页面可能被 CORS 拦截，请换支持 CORS 的服务商，或用本地 Ollama（OLLAMA_ORIGINS=*）');
    }finally{
      clearTimeout(timer);
    }
    if (!res.ok){
      let detail = '';
      try{ detail = (await res.text()).slice(0, 200); }catch(_e){}
      throw new Error('API 返回 HTTP ' + res.status + ' ' + (res.statusText || '') + (detail ? '：' + detail : ''));
    }
    let data;
    try{ data = await res.json(); }
    catch(_e){ throw new Error('API 响应不是合法 JSON'); }
    let content = '';
    try{ content = data.choices[0].message.content; }catch(_e){}
    if (typeof content !== 'string' || !content.trim()) throw new Error('API 响应缺少 choices[0].message.content');
    return content;
  }

  // ---------- WorkBuddy 内置模型通道（免密钥，走云服务 LLM API） ----------
  // client 懒初始化并缓存；模型目录 models.list() 动态填充；chat.completions 必须 stream:true
  let wbClient = null;
  let wbModels = [];           // 过滤 disabled 后的可用模型
  let wbModelsLoaded = false;  // 本次会话已成功拉取过模型目录
  let wbModelsLoading = false;

  function getWbSdk(){
    const sdk = window.WorkBuddyCloud;
    if (!sdk || typeof sdk.createWorkBuddyCloud !== 'function'){
      throw new Error('WorkBuddy 云 SDK 未加载');
    }
    return sdk;
  }
  async function getWBClient(){
    if (WB_CHANNEL_DISABLED) throw new Error('WorkBuddy 模型通道已停用（已下线）');
    if (BYOK_ONLY) throw new Error('免费公开版不提供平台 AI，请使用自定义 API 或本地 Ollama');
    if (wbClient) return wbClient;
    const sdk = getWbSdk();
    wbClient = sdk.createWorkBuddyCloud({ endpoint: WB_CFG.endpoint, publishableKey: WB_CFG.publishableKey });
    return wbClient;
  }

  function setWbState(msg, kind){
    if (!ui.wbState) return;
    ui.wbState.textContent = msg;
    ui.wbState.style.color = kind === 'err' ? 'var(--danger,#ff5d5d)' : 'var(--muted,#9aa4b2)';
  }

  // 拉取并填充模型下拉：过滤 disabled===true；展示 name ?? id；空目录是合法结果（明确提示）
  async function loadWBModels(){
    if (wbModelsLoading) return;
    if (WB_CHANNEL_DISABLED){ setWbState('WorkBuddy 模型通道已停用（已下线），请使用自定义 API 或本地 Ollama', 'err'); return; }
    if (BYOK_ONLY){ setWbState('免费公开版不提供平台 AI；请使用自定义 API 或本地 Ollama', 'err'); return; }
    if (IS_FILE){ setWbState('WorkBuddy 模型仅在线版可用（本地 file:// 已禁用）', 'err'); return; }
    wbModelsLoading = true;
    if (ui.wbRefresh) ui.wbRefresh.disabled = true;
    setWbState('正在获取模型目录…');
    try{
      const client = await getWBClient();
      const list = await client.llm.models.list();
      const all = Array.isArray(list) ? list : [];
      // 过滤 disabled === true 的模型；id 缺失的条目同样丢弃
      wbModels = all.filter(m => m && m.id && m.disabled !== true);
      wbModelsLoaded = true;
      fillWBModels();
    }catch(e){
      wbModelsLoaded = false;
      setWbState('模型目录获取失败：' + wbErrorText(e), 'err');
    }finally{
      wbModelsLoading = false;
      if (ui.wbRefresh) ui.wbRefresh.disabled = false;
    }
  }

  function fillWBModels(){
    const sel = ui.wbModel;
    if (!sel) return;
    sel.innerHTML = '';
    // V1.5.2 锁定：WB 通道固定平台指定模型，不可自选（目录成功与否只影响状态文案）
    const o = document.createElement('option');
    o.value = WB_LOCKED_MODEL;
    o.textContent = WB_LOCKED_LABEL;
    sel.appendChild(o);
    sel.value = WB_LOCKED_MODEL;
    sel.disabled = true;
    if (ui.wbRefresh) ui.wbRefresh.style.display = 'none';   // 锁定后刷新目录对选择无意义
    localStorage.setItem(LS.wbModel, WB_LOCKED_MODEL);
    setWbState(wbModelsLoaded
      ? '模型已锁定：Hy3（混元思考 · 平台指定，不可自选）'
      : '模型已锁定：Hy3（混元思考 · 平台指定）；模型目录暂未加载，不影响生成');
  }

  // WorkBuddy 通道调用：流式累积 delta.content 得全文，之后走现有 JSON 解析管线（零改动复用）
  async function callWbLLM(modelId, systemPrompt, userPrompt, signal){
    const client = await getWBClient();
    const stream = await client.llm.chat.completions.create({
      model: modelId,
      messages: [
        { role: 'system', content: systemPrompt },   // messages[0] 必须是 system
        { role: 'user',   content: userPrompt },
      ],
      stream: true,            // 强制流式：非流式会被 SDK 以 request_stream_required 拒绝
      temperature: 0.2,
      signal,
    });
    let text = '';
    for await (const chunk of stream){
      const delta = chunk && chunk.choices && chunk.choices[0] && chunk.choices[0].delta;
      if (delta && typeof delta.content === 'string') text += delta.content;
    }
    if (!text.trim()) throw new Error('模型返回内容为空（流式结束但没有 delta.content）');
    return text;
  }

  // CloudOpenAIError 分级文案：看 error.error.code 前缀（auth_/quota_/gateway_/model_/request_/internal_）
  function wbErrorText(e){
    if (e && e.name === 'AbortError'){
      return '请求超时（' + (TIMEOUT_MS/1000) + ' 秒），已取消。可检查网络或换用更快的模型';
    }
    const code = String((e && e.error && e.error.code) || (e && e.code) || '');
    if (code.indexOf('auth_') === 0){
      return 'WorkBuddy 模型需要登录态：请从在线版 cad-editor.app.workbuddy.host 打开后使用'
        + '（服务端按来源域名校验，本地 file:// 无法使用此通道）';
    }
    if (code.indexOf('quota_') === 0){
      let extra = '';
      if (code === 'quota_rate_limited' && e && e.retryAfterMs){
        extra = '（约 ' + Math.max(1, Math.ceil(e.retryAfterMs / 1000)) + ' 秒后可重试）';
      }
      return '模型调用配额受限' + extra + '，请稍后再试，或切换「自定义 API」通道';
    }
    if (code.indexOf('gateway_') === 0 || code.indexOf('model_') === 0){
      return '服务/模型暂不可用（' + (code || 'unknown') + '），请重试；若持续失败请切换「自定义 API」通道';
    }
    if (code.indexOf('request_') === 0){
      return '请求参数问题（' + code + '），不会自动重试：' + String((e && e.message) || '').slice(0, 140);
    }
    if (code.indexOf('internal_') === 0){
      const rid = (e && e.requestId) ? '，requestId: ' + e.requestId : '';
      return '服务内部错误（' + code + rid + '），请重试或稍后再试';
    }
    const msg = (e && e.message) ? String(e.message) : String(e);
    return code ? ('调用失败（' + code + '）：' + msg.slice(0, 140)) : msg.slice(0, 200);
  }

  // ---------- JSON 提取与容错 ----------
  // 1) 剥离 markdown 围栏 2) 截取首个 { 到最后一个 } 3) 去尾逗号兜底
  function extractJSON(text){
    let t = String(text == null ? '' : text).trim();
    const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) t = fence[1].trim();
    const s = t.indexOf('{');
    const e = t.lastIndexOf('}');
    if (s < 0 || e <= s) throw new Error('返回内容中没有找到 JSON 对象（{...}）');
    t = t.slice(s, e + 1);
    try{
      return JSON.parse(t);
    }catch(firstErr){
      // 兜底：去掉尾逗号、单引号包裹的键名不做（风险大），仅处理最常见的尾逗号
      const repaired = t.replace(/,\s*([}\]])/g, '$1');
      try{
        return JSON.parse(repaired);
      }catch(_e){
        throw new Error('返回内容不是合法 JSON（' + String(firstErr.message || firstErr).slice(0, 80) + '），请查看「LLM 原始返回」调试');
      }
    }
  }

  // ---------- 数值/字段纠正 ----------
  function num(v, def){
    if (v == null || v === '') return def;
    const n = Number(v);
    return isFinite(n) ? n : def;
  }
  function numStrict(v, name){
    const n = Number(v);
    if (!isFinite(n)) throw new Error('字段 ' + name + ' 不是有效数字');
    if (Math.abs(n) > MAX_COORD) throw new Error('字段 ' + name + ' 超出范围（±' + MAX_COORD + '）');
    return n;
  }
  function cleanLayer(name){
    const s = String(name == null ? '' : name).replace(/[^\w\-]/g, '');
    return s ? s.slice(0, 31) : AI_LAYER;
  }
  function escapeMText(t){
    return String(t).replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
  }

  // ---------- 2D：JSON → DXF 组码实体 ----------
  // 返回 [{type, groups}]；非法实体跳过（不计入），全部无效则抛错
  function build2DEntities(json){
    const ents = json && Array.isArray(json.entities) ? json.entities : null;
    if (!ents || !ents.length) throw new Error('JSON 中没有 entities 数组');
    if (ents.length > MAX_ENTITIES) throw new Error('entities 数量超过上限（' + MAX_ENTITIES + '）');
    const out = [];
    for (const e of ents){
      if (!e || typeof e !== 'object') continue;
      const layer = cleanLayer(e.layer);
      try{
        switch (e.type){
          case 'line': {
            const x1 = numStrict(e.x1, 'x1'), y1 = numStrict(e.y1, 'y1');
            const x2 = numStrict(e.x2, 'x2'), y2 = numStrict(e.y2, 'y2');
            if (Math.hypot(x2-x1, y2-y1) < 1e-9) continue;
            out.push({ type:'LINE', groups:[
              [0,'LINE'],[8,layer],[10,x1],[20,y1],[30,0],[11,x2],[21,y2],[31,0],
            ]});
            break;
          }
          case 'circle': {
            const cx = numStrict(e.cx, 'cx'), cy = numStrict(e.cy, 'cy');
            const r  = numStrict(e.r, 'r');
            if (!(r > 0)) continue;
            out.push({ type:'CIRCLE', groups:[
              [0,'CIRCLE'],[8,layer],[10,cx],[20,cy],[30,0],[40,r],
            ]});
            break;
          }
          case 'arc': {
            const cx = numStrict(e.cx, 'cx'), cy = numStrict(e.cy, 'cy');
            const r  = numStrict(e.r, 'r');
            if (!(r > 0)) continue;
            let a0 = numStrict(e.startAngle, 'startAngle');
            let a1 = numStrict(e.endAngle, 'endAngle');
            while (a1 <= a0) a1 += 360;              // 保证 start < end
            if (a1 - a0 > 360) a1 = a0 + 360;
            out.push({ type:'ARC', groups:[
              [0,'ARC'],[8,layer],[10,cx],[20,cy],[30,0],[40,r],[50,a0],[51,a1],
            ]});
            break;
          }
          case 'polyline': {
            const pts = normPoints(e.points);
            if (!pts) continue;
            const closed = !!e.closed && pts.length >= 3;
            const g = [[0,'LWPOLYLINE'],[8,layer],[90,pts.length],[70,closed?1:0]];
            for (const p of pts){ g.push([10, p[0]], [20, p[1]]); }
            out.push({ type:'LWPOLYLINE', groups:g });
            break;
          }
          case 'rect': {
            let x = numStrict(e.x, 'x'), y = numStrict(e.y, 'y');
            let w = numStrict(e.w, 'w'), h = numStrict(e.h, 'h');
            if (w < 0){ x += w; w = -w; }             // 负宽高归一化
            if (h < 0){ y += h; h = -h; }
            if (w < 1e-9 || h < 1e-9) continue;
            const g = [[0,'LWPOLYLINE'],[8,layer],[90,4],[70,1],
              [10,x],[20,y],[10,x+w],[20,y],[10,x+w],[20,y+h],[10,x],[20,y+h]];
            out.push({ type:'LWPOLYLINE', groups:g });
            break;
          }
          case 'text': {
            const txt = String(e.text == null ? '' : e.text).slice(0, 500);
            if (!txt) continue;
            const x = numStrict(e.x, 'x'), y = numStrict(e.y, 'y');
            const hgt = Math.max(0.1, Math.min(MAX_COORD, num(e.height, 2.5)));
            out.push({ type:'MTEXT', groups:[
              [0,'MTEXT'],[8,layer],[10,x],[20,y],[30,0],[40,hgt],[71,5],
              [1,escapeMText(txt)],[50, num(e.rotate, 0)],[7,'STANDARD'],[210,0],[220,0],[230,1],
            ]});
            break;
          }
          default:
            continue;   // 未知类型跳过
        }
      }catch(_err){
        continue;       // 单个实体字段非法 → 跳过，不影响其余
      }
    }
    if (!out.length) throw new Error('entities 中没有可识别的图形（支持 line/circle/arc/polyline/rect/text）');
    return out;
  }
  // 点列规整：[[x,y],...] 或 [{x,y},...]；过滤非法点
  function normPoints(raw, minLen){
    if (!Array.isArray(raw)) return null;
    const pts = [];
    for (const p of raw){
      let x, y;
      if (Array.isArray(p)){ x = Number(p[0]); y = Number(p[1]); }
      else if (p && typeof p === 'object'){ x = Number(p.x); y = Number(p.y); }
      else continue;
      if (!isFinite(x) || !isFinite(y)) continue;
      if (Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) continue;
      pts.push([x, y]);
      if (pts.length >= MAX_POINTS) break;
    }
    const need = minLen || 2;
    return pts.length >= need ? pts : null;
  }

  // ---------- 2D：插入画布（复用现有模型/图层/撤销体系） ----------
  function ensure2DModel(){
    if (state.model) return;
    state.model = { header:{}, layers:{}, blocks:{}, blockBase:{}, entities:[], linetypes:{} };
    state.fileName = 'AI绘图';
    state._dimSeq = 1000;
    state.undoStack = []; state.redoStack = [];
    state.layerVisible = {};
    const sf = document.getElementById('stFile');
    if (sf) sf.textContent = state.fileName;
    const hint = document.getElementById('hint');
    if (hint) hint.style.display = 'none';
  }
  function ensure2DLayer(name, aci){
    const m = state.model;
    if (!m.layers[name]) m.layers[name] = { color: aci, flags: 0, linetype: 'CONTINUOUS' };
    if (!(name in state.layerVisible)) state.layerVisible[name] = true;
  }
  function insert2DEntities(built){
    ensure2DModel();
    ensure2DLayer(AI_LAYER, AI_LAYER_ACI);
    let last = null;
    const added = [];
    for (const b of built){
      const ent = { type: b.type, groups: b.groups.map(g => g.slice()) };
      state.model.entities.push(ent);
      added.push(ent);
      last = ent;
    }
    recAdd(added);
    state.drawables = buildDrawables(state.model);
    computeBounds();
    fitView();
    buildLayerUI();
    const cc = document.getElementById('stCount');
    if (cc) cc.textContent = state.drawables.length;
    clearSelectionPanel();
    if (last){
      const d = state.drawables.find(x => x.source === last);
      if (d) selectEntity(d);
    }
    render();
    if (window.CADExperience && typeof window.CADExperience.syncWelcome === 'function') window.CADExperience.syncWelcome();
    return built.length;
  }

  async function ensure3DForAI(){
    if (window.CAD3D && typeof THREE !== 'undefined') return window.CAD3D;
    if (typeof window.CADLoad3D === 'function') await window.CADLoad3D();
    if (!window.CAD3D || typeof THREE === 'undefined') throw new Error('3D 运行时加载失败');
    return window.CAD3D;
  }

  // ---------- 3D：JSON → BufferGeometry src 列表 ----------
  // src 与 core/renderer buildModel 的输入同构：{name, attributes:{position,normal}, index, hex}
  function build3DSrcs(json){
    if (typeof THREE === 'undefined') throw new Error('3D 内核（three.js）未加载');
    const solids = json && Array.isArray(json.solids) ? json.solids : null;
    if (!solids || !solids.length) throw new Error('JSON 中没有 solids 数组');
    if (solids.length > MAX_SOLIDS) throw new Error('solids 数量超过上限（' + MAX_SOLIDS + '）');
    const srcs = [];
    let idx = 0, triTotal = 0;
    for (const s of solids){
      const geos = buildSolidGeometries(s);
      for (const g of geos){
        triTotal += (g.index ? g.index.count : g.attributes.position.count) / 3;
        if (triTotal > 600000) throw new Error('生成三角面数过多（>60 万），请简化描述');
        srcs.push(geoToSrc(g, 'AI_GEN_' + (++idx)));
      }
    }
    if (!srcs.length) throw new Error('solids 中没有可识别的实体（支持 box/cylinder/sphere/cone/torus/extrude）');
    return srcs;
  }
  // 单个 solid → geometry 数组（extrude 多轮廓时可能多个）
  function buildSolidGeometries(s){
    if (!s || typeof s !== 'object') return [];
    const px = num(s.x, 0), py = num(s.y, 0), pz = num(s.z, 0);
    const out = [];
    const push = (g) => { if (g && g.attributes && g.attributes.position && g.attributes.position.count >= 3) out.push(g); };
    switch (s.op){
      case 'box': {
        const w = num(s.w, 0), h = num(s.h, 0), d = num(s.d, 0);
        if (!(w > 0 && h > 0 && d > 0)) return out;
        const g = new THREE.BoxGeometry(w, h, d);
        g.translate(px + w/2, py + h/2, pz + d/2);
        push(g);
        break;
      }
      case 'cylinder': {
        const r = num(s.r, 0), h = num(s.h, 0);
        if (!(r > 0 && h > 0)) return out;
        const g = new THREE.CylinderGeometry(r, r, h, 40);
        g.translate(px, py + h/2, pz);
        push(g);
        break;
      }
      case 'sphere': {
        const r = num(s.r, 0);
        if (!(r > 0)) return out;
        const g = new THREE.SphereGeometry(r, 28, 18);
        g.translate(px, py + r, pz);
        push(g);
        break;
      }
      case 'cone': {
        const r = num(s.r, 0), h = num(s.h, 0);
        if (!(r > 0 && h > 0)) return out;
        const g = new THREE.ConeGeometry(r, h, 40);
        g.translate(px, py + h/2, pz);
        push(g);
        break;
      }
      case 'torus': {
        const r = num(s.r, 0), tube = Math.min(num(s.tube, r/4), r);
        if (!(r > 0 && tube > 0)) return out;
        const g = new THREE.TorusGeometry(r, tube, 14, 40);
        g.rotateX(Math.PI/2);                     // 平放（轴向 Y）
        g.translate(px, py + tube, pz);
        push(g);
        break;
      }
      case 'extrude': {
        const depth = num(s.depth, 0);
        if (!(depth > 0)) return out;
        for (const shape of shapesFromProfile(s.profile)){
          const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 40 });
          // 轮廓(X,Y) → 场景(X,Z)，挤出方向 +Z → +Y（先转后抬）
          g.rotateX(Math.PI/2);
          g.translate(px, py + depth, pz);
          push(g);
        }
        break;
      }
      default:
        break;   // 未知 op 忽略
    }
    return out;
  }
  // profile.entities（2D schema 子集）→ THREE.Shape 数组（不支持孔洞，多轮廓各自独立挤出）
  function shapesFromProfile(profile){
    const ents = profile && Array.isArray(profile.entities) ? profile.entities : null;
    if (!ents || !ents.length) throw new Error('extrude 缺少 profile.entities');
    const shapes = [];
    for (const pe of ents){
      if (!pe || typeof pe !== 'object') continue;
      if (pe.type === 'polyline' || pe.type === 'rect'){
        let pts;
        if (pe.type === 'rect'){
          let x = num(pe.x, 0), y = num(pe.y, 0), w = num(pe.w, 0), h = num(pe.h, 0);
          if (w < 0){ x += w; w = -w; }
          if (h < 0){ y += h; h = -h; }
          if (!(w > 0 && h > 0)) continue;
          pts = [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
        } else {
          pts = normPoints(pe.points, 3);
          if (!pts) continue;
        }
        if (pts.length < 3) continue;
        const sh = new THREE.Shape();
        sh.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) sh.lineTo(pts[i][0], pts[i][1]);
        sh.closePath();
        shapes.push(sh);
      } else if (pe.type === 'circle'){
        const r = num(pe.r, 0);
        if (!(r > 0)) continue;
        const sh = new THREE.Shape();
        sh.absarc(num(pe.cx, 0), num(pe.cy, 0), r, 0, Math.PI*2, false);
        shapes.push(sh);
      }
      // line/text/arc 不参与轮廓，忽略
    }
    if (!shapes.length) throw new Error('profile 中没有有效轮廓（支持 polyline/rect/circle）');
    return shapes;
  }
  // geometry → c3d buildModel 兼容 src（拷贝数组，断开与临时 geometry 的引用）
  function geoToSrc(g, name){
    const pos = g.attributes.position.array;
    const nrm = g.attributes.normal ? g.attributes.normal.array : null;
    const idx = g.index ? g.index.array : null;
    const src = {
      name,
      attributes: { position: { array: pos.slice() }, normal: nrm ? { array: nrm.slice() } : null },
      index: idx ? { array: idx.slice() } : null,
      hex: AI_HEX,
    };
    g.dispose();
    return src;
  }

  // ---------- 生成预览 ----------
  function clearPending(){
    pendingResult = null;
    if (typeof state !== 'undefined') { state.aiPreview = []; if (typeof render === 'function') render(); }
    if (!ui.preview) return;
    ui.preview.classList.remove('show');
    ui.previewMeta.textContent = '';
  }
  function stagePending(kind, payload, count, summary){
    pendingResult = { kind, payload, count };
    if (kind === '2d' && typeof buildDrawables === 'function'){
      try {
        const base = (typeof state !== 'undefined' && state.model) ? state.model : { header:{}, layers:{}, blocks:{}, blockBase:{}, entities:[], linetypes:{} };
        const tmp = Object.assign({}, base, { entities: payload.map(e => ({ type:e.type, groups:e.groups.map(g => g.slice()) })), blocks: base.blocks || {} });
        state.aiPreview = buildDrawables(tmp);
        if (typeof render === 'function') render();
      } catch(_e) { if (typeof state !== 'undefined') state.aiPreview = []; }
    }
    if (!ui.preview) return;
    ui.previewTitle.textContent = (kind === '2d' ? '2D 生成预览' : '3D 生成预览');
    ui.previewMeta.textContent = '共 ' + count + ' 个对象\n' + summary + '\n确认无误后点击「插入」；不会自动修改当前文件。';
    ui.preview.classList.add('show');
  }
  async function applyPending(){
    if (!pendingResult || busy) return;
    const p = pendingResult;
    setBusy(true, '正在写入…');
    try{
      if (p.kind === '2d'){
        const n = insert2DEntities(p.payload);
        setStatus('✓ 已插入 ' + n + ' 个 2D 实体到「' + AI_LAYER + '」图层，可继续编辑 / 标注 / 导出 DXF', 'ok');
      } else {
        const c3d = await ensure3DForAI();
        if (!c3d.ai) throw new Error('3D 模块未就绪（CAD3D.ai 未加载）');
        const n = c3d.ai.add(p.payload, { hex: AI_HEX });
        if (!n) throw new Error('3D 实体全部无效，未能加入场景');
        setStatus('✓ 已插入 ' + n + ' 个 3D 实体（AI_GEN_*），可点选、变换、改色或导出 GLB', 'ok');
      }
      clearPending();
    }catch(e){
      setStatus('✗ ' + (e && e.message ? e.message : String(e)), 'err');
    }finally{
      setBusy(false, '正在写入…');
    }
  }

  // ---------- 主流程 ----------
  async function generate(){
    if (busy) return;
    buildUI();
    if (mode === 'assist'){
      const prompt = ui.prompt.value.trim();
      const taskId = (assistantTask === 'custom' || prompt) ? 'custom' : (assistantTask || 'explain');
      return generateAdvice(taskId);
    }
    const prompt = ui.prompt.value.trim();
    if (!prompt){ setStatus('请先输入图形描述', 'err'); return; }
    let cfg;
    try{ cfg = readConfig(); }
    catch(e){ setStatus(e.message, 'err'); return; }
    setBusy(true, '⏳ 正在请求模型…');
    setStatus('正在请求 ' + cfg.model + ' …', '');
    try{
      const sys = (mode === '2d') ? SYS_2D : SYS_3D;
      const raw = await callConfiguredLLM(cfg, sys, prompt);
      showRaw(raw);
      setStatus('正在解析几何 JSON…', '');
      const data = extractJSON(raw);
      if (mode === '2d'){
        const built = build2DEntities(data);
        const types = built.reduce((m, e) => { m[e.type] = (m[e.type] || 0) + 1; return m; }, {});
        stagePending('2d', built, built.length, '类型：' + Object.entries(types).map(([k,v]) => k + ' × ' + v).join('，'));
        setStatus('✓ 已生成 ' + built.length + ' 个 2D 实体，请预览后确认插入', 'ok');
      } else {
        await ensure3DForAI();
        const srcs = build3DSrcs(data);
        stagePending('3d', srcs, srcs.length, '实体：' + srcs.map(s => s.name).join('，'));
        setStatus('✓ 已生成 ' + srcs.length + ' 个 3D 实体，请预览后确认插入', 'ok');
      }
    }catch(e){
      setStatus('✗ ' + (e && e.message ? e.message : String(e)), 'err');
    }finally{
      setBusy(false, '⏳ 正在请求模型…');
    }
  }

  // ---------- AI 审图解读（阶段 4：企业规范助手版） ----------
  // 流程：issues → KB.search（轻量 RAG） → 知识库上下文 → LLM 解读
  // 如果 KB 为空，SYS_REVIEW 里的铁则 3 会强制 LLM 标注 [通用建议]
  async function reviewIssues(issues, opts){
    opts = opts || {};
    let cfg;
    try{ cfg = readConfig(); }
    catch(e){ throw new Error('AI 未配置：' + e.message + '（点击工具栏 ✨ AI 工程助手 → 选择模型来源并完成配置）'); }

    // 阶段 4：知识库检索 — 把 issues 的 rule + title + detail 拼成查询
    let kbContext = [];
    const KB = window.CADKB;
    if (KB){
      const scope = opts.scope || (KB.getScope ? KB.getScope() : { enterprise:'*', project:'*' });
      const qText = (issues || []).map(i => (i.rule || '') + ' ' + (i.title || '') + ' ' + (i.detail || '')).join(' ');
      if (qText.trim()){
        try {
          const hits = KB.search(qText, scope, 6);
          kbContext = hits.map(h => ({
            id: h.entry.id,
            type: h.entry.type,
            title: h.entry.title,
            clause: h.entry.clause || '',
            content: h.snippet || h.entry.content,
            applicableProcesses: h.entry.applicableProcesses || [],
            score: h.score,
          }));
        } catch(e) { /* KB search 失败不阻塞审图 */ }
      }
    }

    // 阶段 4：工艺能力边界 — 把已确认的能力也喂进去（只读不猜）
    let procCaps = [];
    const PC = window.CADProcessCapability;
    if (PC){
      try {
        const verifiedList = PC.listVerified();
        procCaps = verifiedList.map(c => ({
          process: c.process,
          values: c.values,
          verifiedAt: c.verifiedAt,
          note: c.note,
        }));
      } catch(e) {}
    }

    const issuesJSON = JSON.stringify((issues || []).map(i => ({
      level: i.level, rule: i.rule, title: i.title, detail: i.detail,
      ruleId: i.ruleId || '',
    })));

    // 构造完整用户输入（issues + kb + caps 三合一）
    const userInputObj = {
      issues: JSON.parse(issuesJSON),
      knowledge: kbContext,       // 可为空数组 → LLM 须标通用建议
      processCapabilities: procCaps,  // 已确认的工艺能力
      note: kbContext.length
        ? '以下知识库条目可能与本次审图问题相关。请在建议中引用具体来源。'
        : '当前没有企业/标准知识库条目可用。请在总评开头写 [通用建议，无企业/标准依据]。',
    };

    return await callConfiguredLLM(cfg, SYS_REVIEW, JSON.stringify(userInputObj));
  }

  // ---------- 对外接口（供测试 / 控制台调用） ----------
  window.CADAI = {
    open: openPanel,
    close: closePanel,
    toggle: togglePanel,
    setMode: (m) => { buildUI(); setMode(m === '3d' || m === '2d' ? m : 'assist', true); },
    get mode(){ return mode; },
    runTask: (taskId) => generateAdvice(taskId),
    get assistantTask(){ return assistantTask; },
    get lastRaw(){ return lastRaw; },
    // AI 审图解读（阶段 4：知识库+工艺能力边界版）
    review: reviewIssues,
    // 阶段 4：辅助函数（UI 入口）
    getKBSize: () => window.CADKB ? window.CADKB.size() : 0,
    getKBCount: () => window.CADKB ? window.CADKB.size() : 0,
    getVerifiedCaps: () => window.CADProcessCapability ? window.CADProcessCapability.listVerified() : [],
    // 测试钩子：纯函数直接暴露
    _test: {
      extractJSON, build2DEntities, build3DSrcs, readConfig,
      SYS_2D, SYS_3D, SYS_REVIEW, SYS_ENGINEER, ENGINEER_TASKS, buildEngineeringContext, LS,
      // 模型来源（WorkBuddy / 自定义 API）
      IS_FILE,
      BYOK_ONLY,
      WB_CHANNEL_DISABLED,
      get provider(){ return provider; },
      setProvider,
      effectiveProvider,
      wbErrorText,
      loadWBModels,
      get wbModels(){ return wbModels; },
      get wbModelsLoaded(){ return wbModelsLoaded; },
      get wbClient(){ return wbClient; },
      callWbLLM,
      WB_ENDPOINT: WB_CFG.endpoint,   // 只暴露 endpoint，不暴露 publishableKey（禁止写入日志）
      // 阶段 4：知识库 + 工艺能力（测试钩子也暴露）
      get KB(){ return window.CADKB; },
      get ProcessCapability(){ return window.CADProcessCapability; },
    },
  };

  // DOM 就绪后预置工具栏按钮（脚本位于 body 末尾，DOM 已就绪）
  buildUI();
})();
