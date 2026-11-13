// CADReview 审图模块回归（14 条硬规则 + 报告导出 + 图面标记）
// 运行：node review_e2e.cjs
// 可用环境变量覆盖：CAD_TEST_PLAYWRIGHT / CAD_TEST_EDGE / CAD_TEST_PAGE / CAD_TEST_DWG
const {resolvePlaywright, resolveEdge, pageUrl, fixture} = require('./test_helpers.cjs');
const {chromium} = resolvePlaywright();
const EDGE = resolveEdge();
const PAGE = pageUrl();
const DWG = process.env.CAD_TEST_DWG || fixture('minimal.dxf');

let pass = 0, fail = 0;
const chk = (n, ok, extra) => { console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (extra ? ' | ' + extra : '')); ok ? pass++ : fail++; };

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true, args: ['--allow-file-access-from-files'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(PAGE, { waitUntil: 'load' });
  await p.waitForTimeout(500);
  chk('页面加载无 JS 错误', errs.length === 0, errs.join('; ').slice(0, 120));

  const meta = await p.evaluate(() => ({
    version: window.CADReview ? window.CADReview.version : '',
    rules: window.CADReview ? Object.keys(window.CADReview._rules) : [],
    stdBtn: (document.getElementById('btnReviewStandard') || {}).textContent || '',
    mfgBtn: (document.getElementById('btnReviewMfg') || {}).textContent || '',
    oldBtn: !!document.getElementById('btnReview'),
  }));
  chk('审图模块已注入', !!meta.version, 'v' + meta.version);
  chk('70 条规则全部注册', meta.rules.length === 70, meta.rules.join(','));
  chk('工具栏存在规范性与可加工性双入口',
      /图纸规范性审查/.test(meta.stdBtn) && /可加工性审查/.test(meta.mfgBtn),
      JSON.stringify({ std: meta.stdBtn, mfg: meta.mfgBtn }));
  chk('原全量审图按钮已移除', !meta.oldBtn);

  // ---------- 规则单元测试（合成数据，不依赖图纸） ----------
  const unit = await p.evaluate(() => {
    const CR = window.CADReview;
    const R = CR._rules;
    const dim = (o) => Object.assign({ dimType: 0, axis: 'h', a: 0, b: 10, span: 10, meas: 10, skew: false, text: '', value: 10, ent: null, linePos: [0, 0], textPos: [0, 0], layer: '0' }, o);
    const txtEnt = (text, x, y, layer) => ({ type: 'TEXT', groups: [[1, text], [10, x], [20, y], [8, layer || 'TEXT']] });
    const has = (list, rule) => list.some(i => i.rule === rule);
    const out = {};

    // 规则 8：标注值与实测不符
    out.r8_bad = R.ruleDimValueMatch([dim({ text: '50', value: 50, meas: 52 })]).length;
    out.r8_ok = R.ruleDimValueMatch([dim({ text: '50', value: 50, meas: 50.1 })]).length;
    out.r8_intRound = R.ruleDimValueMatch([dim({ text: '12', value: 12, meas: 12.4 })]).length;
    out.r8_skew = R.ruleDimValueMatch([dim({ text: '50', value: 50, meas: 52, skew: true })]).length;
    // 放大图 3:1：文字/几何比例成簇（≈0.33），整簇跳过，不视为改值
    out.r8_scaleCluster = R.ruleDimValueMatch([
      dim({ text: '8.6', value: 8.6, meas: 25.8 }),
      dim({ text: '10.2', value: 10.2, meas: 30.6 }),
      dim({ text: '2.4', value: 2.4, meas: 7.2 }),
    ]).length;

    // parseDimValue 公差后缀解析（v0.12.1 修复：公差值的正/负号不应干扰基本尺寸提取）
    const PDV = window.CADReview._parseDimValue;
    out.pdv_plain = PDV('100', 100);                // 纯基本尺寸 → 100
    out.pdv_tolNeg = PDV('Ø100-0.03-0.05', 100);   // 双向负公差（用户截图场景）→ 100
    out.pdv_tolPos = PDV('100+0.1-0.05', 100);     // 双向公差 → 100
    out.pdv_tolSym = PDV('100±0.05', 100);          // 对称公差 → 100
    out.pdv_fit = PDV('100H7/g6', 100);             // 配合代号 → 100
    out.pdv_negOnly = PDV('-0.03', 100);            // 只有公差值（无基本尺寸）→ fallback meas
    out.pdv_auto = PDV('<>', 100);                  // 自动占位 → fallback meas

    // 规则 9：技术要求完整性（判定口径：A 有标题做缺项提示 / B 分散表述视为覆盖 / C 中文≥5 且全无才 warn / D 英文模板静默）
    out.r9_missingBlock = R.ruleTechReq([
      { text: '零件 A', ent: null }, { text: '图号 TJ-01', ent: null }, { text: '名称 法兰', ent: null },
      { text: '材料 2Cr13', ent: null }, { text: '比例 1:1', ent: null },
    ]).length;
    out.r9_scattered = R.ruleTechReq([
      { text: '零件 A', ent: null }, { text: '图号 TJ-01', ent: null }, { text: '未注公差按 GB/T 1804-m', ent: null },
      { text: '材料 2Cr13', ent: null }, { text: '比例 1:1', ent: null },
    ]).length;
    out.r9_english = R.ruleTechReq([{ text: 'FLANGE', ent: null }, { text: 'SCALE 1:1', ent: null }]).length;
    out.r9_hasNever = R.ruleTechReq([{ text: '技术要求：未注公差按 GB/T 1804-m', ent: null }])
      .filter(i => i.level === 'info').length;
    out.r9_full = R.ruleTechReq([{ text: '技术要求：热处理 HRC45，表面处理镀铬', ent: null }]).length;
    out.r9_empty = R.ruleTechReq([]).length;

    // 规则 10：比例规范
    out.r10_bad = R.ruleScale([{ text: '比例 1:3', ent: null }]).length;
    out.r10_ok = R.ruleScale([{ text: '比例 1:1', ent: null }]).length + R.ruleScale([{ text: '比例 2:1', ent: null }]).length;
    out.r10_none = R.ruleScale([{ text: '图号 TJ-01', ent: null }]).length;

    // 既有规则抽样回归
    out.r1_conflict = R.ruleDuplicateDims([
      dim({ a: 0, b: 10, text: '10', value: 10 }), dim({ a: 0, b: 10, text: '12', value: 12 }),
    ]).filter(i => i.level === 'error').length;
    out.r1_offset = R.ruleDuplicateDims([
      dim({ linePos: [5, 10], textPos: [5, 10] }),
      dim({ linePos: [5, 20], textPos: [5, 20] }),
    ]).length;
    out.r1_vertOffset = R.ruleDuplicateDims([
      dim({ axis: 'v', a: 0, b: 20, span: 20, linePos: [10, 5], textPos: [10, 5] }),
      dim({ axis: 'v', a: 0, b: 20, span: 20, linePos: [30, 5], textPos: [30, 5] }),
    ]).length;
    out.r1_same = R.ruleDuplicateDims([
      dim({ linePos: [5, 10], textPos: [5, 10] }),
      dim({ linePos: [5, 10], textPos: [5, 10] }),
    ]).length;
    out.r1_layer = R.ruleDuplicateDims([
      dim({ linePos: [5, 10], textPos: [5, 10], layer: 'A' }),
      dim({ linePos: [5, 10], textPos: [5, 10], layer: 'B' }),
    ]).length;

    out.r2_chain = R.ruleDimChains([
      dim({ a: 0, b: 100, span: 100, text: '100', value: 100 }),
      dim({ a: 0, b: 40, span: 40, text: '40', value: 40 }),
      dim({ a: 40, b: 100, span: 60, text: '70', value: 70 }),
    ]).length;
    out.r3_noTol = R.ruleMissingTolerance([
      dim({ text: '', value: 10 }), dim({ text: '', value: 20 }), dim({ text: '', value: 30 }),
    ], []).length;
    out.r6_ra = R.ruleRoughness([dim({})], [{ text: '粗糙度 Ra1.5', ent: null }]).length;
    out.r7_mat = R.ruleMaterial([{ text: '材料 45#', ent: null }]).length;
    // R7 材料牌号：JIS 铝 A 前缀 / 形状后缀 / 非 T 状态（用户截图 A6061-T6 误报）
    out.r7_jisAlu = R.ruleMaterial([{ text: '材料：A6061-T6', ent: null }]).length;
    out.r7_jisAluSeries = [
      '材料 A6061', '材料 A6061P-T6', '材料 A6061BD-T6', '材料 AA6061-T6',
      '材料 A5052-H32', '材料 A7075-T651', '材料 A6063-T5', '材料 A1100-H14',
      '材料 A2017-T4', '材料 6061-O', '材料 5052-H32',
    ].filter(s => R.ruleMaterial([{ text: s, ent: null }])
      .some(i => /未识别为已知材料牌号/.test(i.title || ''))).length;
    out.r7_badGrade = R.ruleMaterial([{ text: '材料 2Crl3', ent: null }]).length;
    out.r7_badGrade2 = R.ruleMaterial([{ text: '材料 40Gr', ent: null }]).length;
    out.r7_jisBad = R.ruleMaterial([{ text: '材料 A9999-T6', ent: null }]).length;
    out.r5_datum = R.ruleDatumRefs({
      entities: [{ type: 'TOLERANCE', groups: [[1, '{\\Fgdt;j}%%v0.05%%v%%vA%%vA']] }],
      blocks: {},
    }).length;

    // R5 基准符号识别：方框字母 B 即使落在分区字母区间，也必须被识别
    const marks = window.CADReview._collectDatumMarks({
      entities: [
        { type: 'TEXT', groups: [[1, 'B'], [10, 10], [20, 10], [40, 2.5]] },
        { type: 'LWPOLYLINE', groups: [[70, 1], [10, 8], [20, 8], [10, 12], [20, 8], [10, 12], [20, 12], [10, 8], [20, 12]] },
        { type: 'TEXT', groups: [[1, 'C'], [10, 0], [20, 0], [40, 2.5]] },
        { type: 'TEXT', groups: [[1, 'D'], [10, 0], [20, 5], [40, 2.5]] },
        { type: 'TEXT', groups: [[1, 'E'], [10, 0], [20, 10], [40, 2.5]] },
        { type: 'TEXT', groups: [[1, 'F'], [10, 0], [20, 15], [40, 2.5]] },
      ],
      blocks: {},
    });
    out.r5_letters = Array.from(marks.letters).sort();
    out.r5_zone = marks.zone;

    // 基准符号做成块（块内 方框+字母）：块名不含 datum，也必须识别
    const blockMark = window.CADReview._collectDatumMarks({
      entities: [{ type: 'INSERT', groups: [[2, '*U7'], [10, 0], [20, 0]] }],
      blocks: { '*U7': [
        { type: 'TEXT', groups: [[1, 'B'], [10, 0], [20, 0], [40, 2.5]] },
        { type: 'LWPOLYLINE', groups: [[70, 1], [10, -2], [20, -2], [10, 2], [20, -2], [10, 2], [20, 2], [10, -2], [20, 2]] },
      ] },
    });
    out.r5_blockLetters = Array.from(blockMark.letters).sort();

    // 规则 11：材料与热处理/表面处理的工艺匹配（只判明确矛盾）
    const mat = (s) => [{ text: s, ent: null }];
    out.r11_aluHeat = R.ruleProcessMatch(mat('材料 6061-T6 技术要求：淬火 HRC40')).length;
    out.r11_ssHeat = R.ruleProcessMatch(mat('材料 304 技术要求：淬火处理')).length;
    out.r11_ssBlack = R.ruleProcessMatch(mat('材料 304 表面处理：发黑')).length;
    out.r11_lowCarbon = R.ruleProcessMatch(mat('材料 Q235 技术要求：淬火 HRC45')).length;
    out.r11_carburized = R.ruleProcessMatch(mat('材料 Q235 技术要求：渗碳淬火 HRC58')).length;
    out.r11_45ok = R.ruleProcessMatch(mat('材料 45 技术要求：淬火 HRC45')).length;

    // 规则 12：紧公差与粗糙度匹配（无粗糙度标注时交给规则 6，不重复报）
    out.r12_bad = R.rulePrecisionRoughness([dim({ text: '50±0.01' })], [{ text: '粗糙度 Ra3.2', ent: null }]).length;
    out.r12_ok = R.rulePrecisionRoughness([dim({ text: '50±0.01' })], [{ text: '粗糙度 Ra0.4', ent: null }]).length;
    out.r12_nora = R.rulePrecisionRoughness([dim({ text: '50±0.01' })], []).length;
    out.r12_fit = R.rulePrecisionRoughness([dim({ text: '50H6' })], [{ text: '其余 Ra6.3', ent: null }]).length;
    out.r12_radius = R.rulePrecisionRoughness([dim({ text: 'R5' })], [{ text: '其余 Ra6.3', ent: null }]).length;

    // 规则 13：孔深径比
    out.r13_hole = R.ruleHoleMachining([{ text: 'Φ8 深60', ent: null }]).length;
    out.r13_ok = R.ruleHoleMachining([{ text: 'Φ10 深20', ent: null }]).length;
    out.r13_thread = R.ruleHoleMachining([{ text: 'M6 深30', ent: null }]).length;
    out.r13_hard = R.ruleHoleMachining([{ text: 'Φ5 深80', ent: null }])
      .filter(i => i.level === 'warn').length;
    out.r13_nodepth = R.ruleHoleMachining([{ text: 'Φ8', ent: null }]).length;

    // 规则 14：内尖角清角（L 形轮廓 1 个凹角；矩形不报；已注明未注圆角则静默）
    const lp = (pts, layer) => {
      const gs = [[70, 1]];
      for (const q of pts){ gs.push([10, q[0]]); gs.push([20, q[1]]); }
      if (layer) gs.push([8, layer]);
      return { type: 'LWPOLYLINE', groups: gs };
    };
    const L = [[0, 0], [10, 0], [10, 4], [6, 4], [6, 10], [0, 10]];
    out.r14_L = R.ruleSharpCorners({ entities: [lp(L)] }, []).length;
    out.r14_rect = R.ruleSharpCorners({ entities: [lp([[0, 0], [10, 0], [10, 6], [0, 6]])] }, []).length;
    out.r14_decl = R.ruleSharpCorners({ entities: [lp(L)] }, [{ text: '技术要求：未注圆角 R2', ent: null }]).length;
    out.r14_layer = R.ruleSharpCorners({ entities: [lp(L, '图框')] }, []).length;

    // 规则 14b：开放 LINE/ARC 拼环（真实图纸轮廓常被炸成开放段）
    const line = (x1, y1, x2, y2, layer) => {
      const gs = [[10, x1], [20, y1], [11, x2], [21, y2]];
      if (layer) gs.push([8, layer]);
      return { type: 'LINE', groups: gs };
    };
    const seg = (pts, layer) => {
      const list = [];
      for (let i = 0; i < pts.length; i++){
        const a = pts[i], b = pts[(i + 1) % pts.length];
        list.push(line(a[0], a[1], b[0], b[1], layer));
      }
      return list;
    };
    out.r14_loopL = R.ruleSharpCorners({ entities: seg(L) }, []).length;
    out.r14_loopRect = R.ruleSharpCorners({ entities: seg([[0, 0], [10, 0], [10, 6], [0, 6]]) }, []).length;
    out.r14_loopLayer = R.ruleSharpCorners({ entities: seg(L, '图框') }, []).length;
    out.r14_loopOpen = R.ruleSharpCorners({ entities: seg(L).slice(0, 5) }, []).length; // 缺口不闭合
    // 把 L 形凹角所在边换成圆弧：弧边端点不应算尖角
    const withArc = seg(L);
    withArc[2] = { type: 'ARC', groups: [[10, 8], [20, 4], [40, 2], [50, 0], [51, 180]] };
    out.r14_loopArc = R.ruleSharpCorners({ entities: withArc }, []).length;
    // 样条作为曲边参与拼环（端点不判尖角）
    const withSpl = seg(L);
    withSpl[2] = { type: 'SPLINE', groups: [[10, 10], [20, 4], [10, 6], [20, 4]] };
    out.r14_loopSpline = R.ruleSharpCorners({ entities: withSpl }, []).length;
    out.splineEdges = window.CADReview._openEdges({ entities: withSpl }).length;

    // 视图布局 V1：两个分离的几何簇应识别为两个视图，标注归属最近视图
    const square = (x, y) => [
      line(x, y, x + 100, y, '轮廓'), line(x + 100, y, x + 100, y + 100, '轮廓'),
      line(x + 100, y + 100, x, y + 100, '轮廓'), line(x, y + 100, x, y, '轮廓'),
    ];
    const sa = square(0, 0), sb = square(500, 0);
    const ta = txtEnt('技术要求 A', 10, 10, '标注');
    const tb = txtEnt('技术要求 B', 510, 10, '标注');
    const layout = window.CADReviewLayout.build({ entities: [...sa, ...sb, ta, tb] });
    out.layout_views = layout.views.length;
    out.layout_cross = layout.sameView(sa[0], sb[0]);
    out.layout_annA = layout.viewOf(ta) === layout.viewOf(sa[0]);
    out.layout_annB = layout.viewOf(tb) === layout.viewOf(sb[0]);


    // 规则 33：孔间距 —— 跨图层不同视图不误报
    const circle33 = (x, y, r, layer) => {
      const gs = [[10, x], [20, y], [40, r]];
      if (layer) gs.push([8, layer]);
      return { type: 'CIRCLE', groups: gs };
    };
    out.r33_sameLayerBad = R.ruleHoleSpacing([], { entities: [          // 同图层两孔间距过小 → 提示
      circle33(0, 0, 10, '孔'), circle33(10, 0, 10, '孔'),             // 圆心距=10, maxØ=20, 比值=0.5 < 2
    ]}).length;
    out.r33_sameLayerOk = R.ruleHoleSpacing([], { entities: [          // 同图层间距足够 → 静默
      circle33(0, 0, 10, '孔'), circle33(50, 0, 10, '孔'),            // 圆心距=50, 比值=2.5 ≥ 2
    ]}).length;
    out.r33_diffLayerSilent = R.ruleHoleSpacing([], { entities: [      // 不同图层（不同视图）→ 跳过不误报
      circle33(0, 0, 10, '主视图孔'), circle33(10, 0, 10, '侧视图孔'), // 间距小但图层不同
    ]}).length;
    out.r33_hiddenLayerSkip = R.ruleHoleSpacing([], { entities: [      // 虚线/隐藏层 → 跳过
      circle33(0, 0, 10, '隐藏线'), circle33(10, 0, 10, '隐藏线'),
    ]}).length;
    out.r33_tinyCircleSkip = R.ruleHoleSpacing([], { entities: [       // 极小圆（中心标记）→ 跳过
      circle33(0, 0, 1, '孔'), circle33(5, 0, 1, '孔'),
    ]}).length;

    // R33 误报回归（2026-11-12 用户截图）：法兰中心大孔 Ø81 + PCD R48 上 8 个 Ø10 孔，
    // 右侧有紧邻螺栓孔的「8-M10Ø10」引线标注。旧算法把中心大孔当螺栓孔，
    // 报出「孔间距偏小：48.00mm（≈0.59×Ø）／较小孔直径 81.00mm」——纯误报。
    const flange33 = [circle33(0, 0, 40.5, '轮廓实线层')];
    for (let i = 0; i < 8; i++){
      const a = i * Math.PI / 4;
      flange33.push(circle33(48 * Math.cos(a), 48 * Math.sin(a), 5, '轮廓实线层'));
    }
    const mkTxt33 = (t, x, y) => ({ text: t, ent: txtEnt(t, x, y, '标注层') });
    out.r33_flangeNoFalsePositive = R.ruleHoleSpacing(
      [mkTxt33('8-M10Ø10 均布', 50, 2)], { entities: flange33 }
    ).length;
    out.r33_flangeMultiLabel = R.ruleHoleSpacing(
      [mkTxt33('8-M10Ø10', 50, 2), mkTxt33('6-Ø10', 60, 30), mkTxt33('B-8Ø10', 10, 50)],
      { entities: flange33 }
    ).length;
    out.r33_mixedDiaSilent = R.ruleHoleSpacing([], { entities: [       // 异径孔（中心孔 vs 分布孔）不互比
      circle33(0, 0, 40.5, '孔'), circle33(48, 0, 5, '孔'),
    ]}).length;
    out.r33_equalDiaBad = R.ruleHoleSpacing([], { entities: [          // 正例保护：等径孔确实过近仍要检出
      circle33(0, 0, 5, '孔'), circle33(8, 0, 5, '孔'),
    ]}).length;

    // 规则 34：孔边距必须排除中心线，并使用孔边净距而不是圆心距
    // 关键修复：孔和轮廓**必须在同一图层内**才算边距（跨图层 = 不同视图）
    const circle = (x, y, r, layer='轮廓') => {
      const gs = [[10, x], [20, y], [40, r]];
      gs.push([8, layer]);
      return { type: 'CIRCLE', groups: gs };
    };
    // 外轮廓大框 [[-10,-10],[20,-10],[20,20],[-10,20]] 距中心(5,5)各边 15mm
    const outerBig = lp([[-10, -10], [20, -10], [20, 20], [-10, 20]], '轮廓');
    // centerline0: 穿过孔心的水平线（同图层）→ insideEps 跳过，外轮廓距=15，clear=15-3.2=11.8, dia=6.4 → 11.8≥6.4 不报警
    out.r34_centerline0 = R.ruleMinEdgeDistance([], { entities: [circle(5, 5, 3.2, '轮廓'), line(0, 5, 10, 5, '轮廓'), outerBig] }).length;
    // centerLayer: 同上线但在"中心线"图层 → LOOP_SKIP_LAYER 跳过 → 只有外轮廓 → clear=11.8 ≥ 6.4 → 不报警
    out.r34_centerLayer = R.ruleMinEdgeDistance([], { entities: [circle(5, 5, 3.2, '轮廓'), line(6.5, 0, 6.5, 10, '中心线'), outerBig] }).length;
    // close: 小圆(3,3) r=3.2 在小框[[0,0],[10,0],[10,10],[0,10]]内，距下边=3 → insideEps=0.064, d=3 > 3.136? 3>3.136=NO 跳过...
    // 改用 circle 圆心(3.5, 3.5), r=3.2: 距下边=3.5 > 3.136 ✓, clear=3.5-3.2=0.3, dia=6.4 → 0.3<6.4 报警
    out.r34_close = R.ruleMinEdgeDistance([], { entities: [circle(3.5, 3.5, 3.2, '轮廓'), lp([[0, 0], [10, 0], [10, 10], [0, 10]], '轮廓')] }).length;
    // ok: circle(5,5) r=1（< MIN_HOLE_R=3 跳过）+ 外轮廓 → 无参与实体 → 0 条
    out.r34_ok = R.ruleMinEdgeDistance([], { entities: [circle(5, 5, 1, '轮廓'), lp([[0, 0], [10, 0], [10, 10], [0, 10]], '轮廓')] }).length;
    const r34Issue = R.ruleMinEdgeDistance([], { entities: [circle(3.5, 3.5, 3.2, '轮廓'), lp([[0, 0], [10, 0], [10, 10], [0, 10]], '轮廓')] })[0];
    out.r34_hasEnt = !!(r34Issue && r34Issue.ent && r34Issue.ent.type === 'CIRCLE');
    // 新增：跨图层（不同视图）不误报
    out.r34_diffLayerSilent = R.ruleMinEdgeDistance([], { entities: [
      circle(3.5, 3.5, 3.2, '主视图孔'), lp([[0, 0], [10, 0], [10, 10], [0, 10]], '侧视图轮廓'),
    ]}).length;
    // 新增：极小圆（中心标记）跳过
    out.r34_tinyCircleSkip = R.ruleMinEdgeDistance([], { entities: [
      circle(3.5, 3.5, 1, '轮廓'), lp([[0, 0], [10, 0], [10, 10], [0, 10]], '轮廓'),
    ]}).length;

    // 基准识别：字母被圆圈住（块内的圆形基准符号）
    const datumBlk = {
      entities: [{ type: 'INSERT', groups: [[2, 'SYM1']] }],
      blocks: {
        SYM1: [
          { type: 'TEXT', groups: [[1, 'B'], [10, 5], [20, 5], [40, 3]] },
          { type: 'CIRCLE', groups: [[10, 5], [20, 5], [40, 3.2]] },
        ],
      },
    };
    out.rDatumCircle = window.CADReview._collectDatumMarks(datumBlk).letters.has('B') ? 1 : 0;
    const bigBlk = {
      entities: [{ type: 'INSERT', groups: [[2, 'SYM2']] }],
      blocks: {
        SYM2: [
          { type: 'TEXT', groups: [[1, 'Z'], [10, 50], [20, 50], [40, 3]] },
          { type: 'CIRCLE', groups: [[10, 50], [20, 50], [40, 20]] },
        ],
      },
    };
    out.rDatumBigCircle = window.CADReview._collectDatumMarks(bigBlk).letters.has('Z') ? 1 : 0;
    // 基准符号的圆比字高大一档（半径≈5 倍字高）、且文字插入点（基线左端）不在圆内，仍要识别
    const wideBlk = {
      entities: [{ type: 'INSERT', groups: [[2, 'SYM3']] }],
      blocks: {
        SYM3: [
          { type: 'TEXT', groups: [[1, 'B'], [10, 95], [20, 96.5], [40, 3]] },
          { type: 'CIRCLE', groups: [[10, 100], [20, 100], [40, 15]] },
        ],
      },
    };
    out.rDatumWideCircle = window.CADReview._collectDatumMarks(wideBlk).letters.has('B') ? 1 : 0;

    // 规则 15：螺纹-底孔匹配
    const tx = (s) => [{ text: s, ent: null }];
    out.r15_ok = R.ruleThreadMinor(tx('M10 底孔Ø8.5')).length;
    out.r15_bad = R.ruleThreadMinor(tx('M10 底孔Ø9.8')).length;
    out.r15_oversize = R.ruleThreadMinor(tx('M10 通孔Ø10')).length;
    out.r15_pitch = R.ruleThreadMinor(tx('M8×1.25 底孔Ø6.8')).length;
    out.r15_nohole = R.ruleThreadMinor(tx('M10 深20')).length;

    // 规则 16：倒角统一说明
    out.r16_none = R.ruleChamferNote(tx('43×43')).length;
    out.r16_one = R.ruleChamferNote(tx('C1')).length;
    out.r16_two = R.ruleChamferNote([{ text: 'C1', ent: null }, { text: '2×45°', ent: null }]).length;
    out.r16_decl = R.ruleChamferNote([{ text: 'C1', ent: null }, { text: '2×45°', ent: null },
                                      { text: '技术要求：未注倒角 C0.5', ent: null }]).length;

    // 规则 17：焊缝规范
    out.r17_none = R.ruleWeldNote(tx('无焊缝标注')).length;
    out.r17_one = R.ruleWeldNote(tx('角焊 8')).length;
    out.r17_two = R.ruleWeldNote([{ text: '角焊 8', ent: null }, { text: '对接焊 V2', ent: null }]).length;
    out.r17_decl = R.ruleWeldNote([{ text: '角焊 8', ent: null }, { text: '其余焊缝按 GB/T 324 执行', ent: null }]).length;

    // 规则 18：沉头沉孔深度
    out.r18_none = R.ruleCounterboreDepth(tx('普通孔 Ø10')).length;
    out.r18_ok = R.ruleCounterboreDepth(tx('沉头 Ø14×6')).length;
    out.r18_bad = R.ruleCounterboreDepth(tx('沉头 Ø14 90°')).length;
    out.r18_deep = R.ruleCounterboreDepth(tx('沉孔 Ø10 深 5')).length;

    // 规则 19：配合代号完整性
    out.r19_none = R.ruleFitNote(tx('Ø50')).length;
    out.r19_full = R.ruleFitNote(tx('Ø50H7/g6')).length;
    out.r19_one = R.ruleFitNote(tx('Ø50H7')).length;
    out.r19_radial = R.ruleFitNote(tx('R5')).length;   // R5 不是配合代号，放过

    // 规则 20：中心孔完整性
    out.r20_none = R.ruleCenterHole(tx('普通孔 Ø10')).length;
    out.r20_ok = R.ruleCenterHole(tx('中心孔 B3.15/7')).length;
    out.r20_short = R.ruleCenterHole(tx('中心孔 A3')).length;
    out.r20_modelOnly = R.ruleCenterHole(tx('A型中心孔')).length;

    // 规则 21：形位公差带值（文本 + 实体都要测）
    out.r21_none = R.ruleGeoTolerance(tx('普通孔 Ø10'), { entities: [] }).length;
    out.r21_textMiss = R.ruleGeoTolerance(tx('位置度 A'), { entities: [] }).length;
    out.r21_textOk = R.ruleGeoTolerance(tx('位置度 0.1 A'), { entities: [] }).length;
    // TOLERANCE 实体：331 有值（有基准）+ 300 为 0
    out.r21_entBad = R.ruleGeoTolerance([], { entities: [
      { type: 'TOLERANCE', groups: [[331, 'A'], [300, 0], [301, 0]] },
    ]}).length;
    // TOLERANCE 实体：无基准组 → 放过
    out.r21_entEmpty = R.ruleGeoTolerance([], { entities: [
      { type: 'TOLERANCE', groups: [[300, 0]] },
    ]}).length;

    // 规则 22：图层命名
    out.r22_allPro = R.ruleLayerNaming({ entities: [
      { type: 'LINE', groups: [[8, '图框_外框线']] },
      { type: 'CIRCLE', groups: [[8, 'TP_THIN']] },
    ] }).length;
    out.r22_allDef = R.ruleLayerNaming({ entities: [
      { type: 'LINE', groups: [[8, '图层1']] },
      { type: 'LINE', groups: [[8, 'Defpoints']] },
    ] }).length;  // 没有专业层 → 放过（可能就是图层没清干净但没混用）
    out.r22_mixed = R.ruleLayerNaming({ entities: [
      { type: 'LINE', groups: [[8, '图框_外框线']] },
      { type: 'CIRCLE', groups: [[8, 'TP_THIN']] },
      { type: 'LINE', groups: [[8, '图层1']] },
    ] }).length;

    // 规则 23：形位公差基准完整性
    out.r23_none = R.ruleGeoTolBasis(tx('普通孔 Ø10'), { entities: [] }).length;
    out.r23_textBad = R.ruleGeoTolBasis(tx('垂直度 0.05'), { entities: [] }).length;   // 无基准字母，无实体
    out.r23_textOk = R.ruleGeoTolBasis(tx('垂直度 0.05 A'), { entities: [] }).length;
    out.r23_entBad = R.ruleGeoTolBasis([], { entities: [
      { type: 'TOLERANCE', groups: [[300, '⊥0.05']] },
    ]}).length;
    out.r23_entOk = R.ruleGeoTolBasis([], { entities: [
      { type: 'TOLERANCE', groups: [[300, '⊥0.05 A']] },
    ]}).length;
    // v0.12.4 核心修复：直径尺寸 Ø84.5 不含形位公差关键词，不应触发 R23
    out.r23_dimNotGT = R.ruleGeoTolBasis(tx('Ø84.5'), { entities: [] }).length;
    out.r23_dimWithTol = R.ruleGeoTolBasis(tx('Ø100 +0.1 -0.05'), { entities: [] }).length;

    // 规则 24：细牙螺纹底孔
    out.r24_none = R.ruleThreadPitch(tx('M8')).length;
    out.r24_ok = R.ruleThreadPitch(tx('M8×1.25 Ø6.8')).length;
    out.r24_bad = R.ruleThreadPitch(tx('M8×1.25')).length;
    out.r24_course = R.ruleThreadPitch(tx('M8×1')).length;   // 粗牙表外（我们 FINE_PITCH 里 M8×1 不在，放过）

    // 规则 25：重复段落
    out.r25_none = R.ruleDuplicateNote(tx('M8')).length;    // 短句放过
    out.r25_two = R.ruleDuplicateNote([{ text: '技术要求：未注倒角 C0.5', ent: null },
                                        { text: '技术要求：未注倒角 C0.5', ent: null }]).length;
    out.r25_diff = R.ruleDuplicateNote([{ text: '技术要求：未注倒角 C0.5', ent: null },
                                        { text: '技术要求：未注倒角 C1', ent: null }]).length;

    out.r25_bracket = R.ruleDuplicateNote([
      { text: '[SEE DETAIL B]', ent: txtEnt('[SEE DETAIL B]', 10, 10) },
      { text: '[SEE DETAIL B]', ent: txtEnt('[SEE DETAIL B]', 100, 100) },
    ]).length;
    out.r25_far = R.ruleDuplicateNote([
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 10, 10) },
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 100, 100) },
    ]).length;
    out.r25_samePos = R.ruleDuplicateNote([
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 10, 10) },
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 10, 10) },
    ]).length;
    out.r25_layer = R.ruleDuplicateNote([
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 10, 10, 'A') },
      { text: '技术要求：未注倒角 C0.5', ent: txtEnt('技术要求：未注倒角 C0.5', 10, 10, 'B') },
    ]).length;

    // 工艺规则范围：未选择工艺时只运行通用规则
    const procList = [
      { rule: '重复标注' }, { rule: 'CNC-最小特征' }, { rule: '3D打印-最小孔径' },
      { rule: '激光切割-开轮廓' }, { rule: '注塑-倒扣' }, { rule: '钣金-孔到折弯距离' },
      { rule: '规范-最小边距' },
    ];
    const rulesOf = (procs) => CR._filterIssuesByProcess(procList, procs).map(x => x.rule);
    out.proc_none = rulesOf([]);
    out.proc_cnc = rulesOf(['cnc']);
    out.proc_print = rulesOf(['print']);
    out.proc_laser = rulesOf(['laser']);
    out.proc_sheet = rulesOf(['sheet']);
    out.proc_mold = rulesOf(['mold']);

    // 图纸规范性审查 / 可加工性审查分类
    out.cat_design = CR._reviewCategory({ rule: '重复标注' });
    out.cat_mfg = CR._reviewCategory({ rule: 'CNC-最小特征' });
    out.cat_thread = CR._reviewCategory({ rule: '工艺性-螺纹' });
    out.cat_minEdge = CR._reviewCategory({ rule: '规范-最小边距' });
    const catIssues = [
      { level: 'info', rule: '重复标注', title: '设计问题', detail: '', ent: null, category: 'design' },
      { level: 'info', rule: 'CNC-最小特征', title: '加工问题', detail: '', ent: null, category: 'manufacturing' },
    ];
    const catHtml = CR._buildReportHTML(catIssues, '');
    const catCsv = CR._buildCSV(catIssues);
    out.cat_report = /catHeader design/.test(catHtml) && /catHeader manufacturing/.test(catHtml);
    out.cat_csv = catCsv.includes('"分类"') && catCsv.includes('"图纸规范性审查"') && catCsv.includes('"可加工性审查"');

    // 第一阶段：模块隔离（构造混合 issues，确定性验证分流，不依赖图纸复杂度）
    const mixIssues = [
      { level: 'warn', rule: '重复标注', title: '规范问题A', detail: '', ent: null, category: 'design' },
      { level: 'warn', rule: 'CNC-最小特征', title: '工艺问题A', detail: '', ent: null, category: 'manufacturing' },
      { level: 'info', rule: '规范-孔间距', title: '规范问题B', detail: '', ent: null, category: 'design' },
      { level: 'info', rule: '工艺性-螺纹', title: '工艺问题B', detail: '', ent: null, category: 'manufacturing' },
    ];
    out.mod_std = CR._filterIssuesByModule(mixIssues, 'drawing-standard').length;
    out.mod_mfg = CR._filterIssuesByModule(mixIssues, 'manufacturability').length;
    out.mod_all = CR._filterIssuesByModule(mixIssues, 'all').length;
    out.mod_derived = mixIssues.map(i => CR._reviewModuleOf(i)).join(',');
    out.mod_reportStd = CR._buildReportHTML(CR._filterIssuesByModule(mixIssues, 'drawing-standard'), '', '图纸规范性审查').includes('模块：图纸规范性审查');
    out.mod_reportMerged = /模块：合并/.test(CR._buildReportHTML(mixIssues, '', '合并（图纸规范性审查 + 可加工性审查）'));

    // 规则 26：焊缝标注缺焊脚值
    out.r26_none = R.ruleWeldK(tx('零件图')).length;
    out.r26_ok = R.ruleWeldK(tx('角焊 K=3')).length;
    out.r26_bad = R.ruleWeldK(tx('角焊 坡口')).length;

    // 规则 27：剖面线缺剖切标识（默认无 HATCH 静默；有 HATCH 但无标记触发）
    out.r27_noHatch = R.ruleSectionMarks([], { entities: [] }).length;
    out.r27_hatchNoMark = R.ruleSectionMarks(tx('技术要求：未注倒角 C0.5'), { entities: [
      { type: 'HATCH' }, { type: 'HATCH' },
    ]}).length;
    out.r27_hatchWithMark = R.ruleSectionMarks(
      [{ text: 'A-A', ent: null }], { entities: [{ type: 'HATCH' }, { type: 'HATCH' }] }).length;

    // 规则 28：形位公差带值 ≤0 的笔误
    out.r28_none = R.ruleTolZero([], { entities: [] }).length;
    out.r28_goodEnt = R.ruleTolZero([], { entities: [
      { type: 'TOLERANCE', groups: [[300, '⊥0.05 A']] },
    ]}).length;
    out.r28_zeroEnt = R.ruleTolZero([], { entities: [
      { type: 'TOLERANCE', groups: [[300, '⊥0 A']] },
    ]}).length;
    out.r28_negEnt = R.ruleTolZero([], { entities: [
      { type: 'TOLERANCE', groups: [[300, '⊥-0.2 A']] },
    ]}).length;
    out.r28_zeroText = R.ruleTolZero(tx('位置度 φ0.00 A'), { entities: [] }).length;   // 正常文本（φ0.00 不是 ≤0 触发条件）
    out.r28_badText = R.ruleTolZero(tx('位置度 φ0.0'), { entities: [] }).length;

    // 规则 29：配合代号脱离基本尺寸
    out.r29_none = R.ruleFitDetached(tx('M8')).length;                       // 无配合代号 → 静默
    out.r29_ok = R.ruleFitDetached(tx('Ø50 H7/g6')).length;                 // 配合代号 + Ø → 静默
    out.r29_bad = R.ruleFitDetached(tx('H7/g6')).length;                     // 只有配合代号 → 提示
    out.r29_loose = R.ruleFitDetached(tx('H7 / g6')).length;                 // 带空格 → 提示

    // 规则 30：尺寸标注图层/颜色
    out.r30_zero = R.ruleDimLayerColor([], { entities: [                     // 默认图层 "0" → 放过
      { type: 'DIMENSION', groups: [[8, '0'], [62, 7]] },
    ]}).length;
    out.r30_pro = R.ruleDimLayerColor([], { entities: [                      // 专业图层 → 放过
      { type: 'DIMENSION', groups: [[8, 'TP_DIM'], [62, 7]] },
    ]}).length;
    out.r30_bad = R.ruleDimLayerColor([], { entities: [                     // 非专业层 + 白色 → 提示
      { type: 'DIMENSION', groups: [[8, '图层1'], [62, 7]] },
    ]}).length;
    out.r30_colorOk = R.ruleDimLayerColor([], { entities: [                 // 非专业层但非白色 → 放过
      { type: 'DIMENSION', groups: [[8, '图层1'], [62, 3]] },
    ]}).length;
    out.r30_cnLabel = R.ruleDimLayerColor([], { entities: [                  // "标注"图层 → 放过（中文）
      { type: 'DIMENSION', groups: [[8, '标注'], [62, 7]] },
    ]}).length;
    out.r30_cnSize = R.ruleDimLayerColor([], { entities: [                   // "尺寸"图层 → 放过（中文）
      { type: 'DIMENSION', groups: [[8, '尺寸'], [62, 7]] },
    ]}).length;
    out.r30_proWs = R.ruleDimLayerColor([], { entities: [                    // 专业图层 + 前导空格 → 放过
      { type: 'DIMENSION', groups: [[8, ' TP_DIM'], [62, 7]] },
    ]}).length;

    // 规则 31：基准字母大小写混用
    // collectDatumMarks 需要真实 model（方框/圆圈/基准符），在合成环境里不触发 → 全 0
    out.r31_noMark = R.ruleDatumCaseInconsistent([], { entities: [] }).length;
    out.ruleNames = Object.keys(R);
    return out;
  });
  chk('R8 改值检出 / 正确值静默', unit.r8_bad === 1 && unit.r8_ok === 0, JSON.stringify({ bad: unit.r8_bad, ok: unit.r8_ok }));
  chk('R8 整数舍入、斜置标注、放大图比例簇均不误报',
      unit.r8_intRound === 0 && unit.r8_skew === 0 && unit.r8_scaleCluster === 0,
      'intRound=' + unit.r8_intRound + ' skew=' + unit.r8_skew + ' cluster=' + unit.r8_scaleCluster);
  chk('parseDimValue 公差后缀解析：正负公差/配合代号不干扰基本尺寸',
      unit.pdv_plain === 100 && unit.pdv_tolNeg === 100 && unit.pdv_tolPos === 100 &&
      unit.pdv_tolSym === 100 && unit.pdv_fit === 100,
      JSON.stringify({ plain: unit.pdv_plain, neg: unit.pdv_tolNeg, pos: unit.pdv_tolPos,
                       sym: unit.pdv_tolSym, fit: unit.pdv_fit }));
  chk('parseDimValue 极端兜底：只有公差值 fallback meas，自动占位 fallback meas',
      unit.pdv_negOnly === 100 && unit.pdv_auto === 100,
      JSON.stringify({ negOnly: unit.pdv_negOnly, auto: unit.pdv_auto }));
  chk('R9 中文图纸且全无技术要求 → 警告', unit.r9_missingBlock === 1);
  chk('R9 分散表述视为覆盖 / 英文模板静默', unit.r9_scattered === 0 && unit.r9_english === 0,
      'scattered=' + unit.r9_scattered + ' english=' + unit.r9_english);
  chk('R9 有段落缺热处理/表面处理 → 1 条提示', unit.r9_hasNever === 1);
  chk('R9 齐全 / 空文本 均静默', unit.r9_full === 0 && unit.r9_empty === 0);
  chk('R10 非优先比例提示 / 优先比例静默', unit.r10_bad === 1 && unit.r10_ok === 0 && unit.r10_none === 0, JSON.stringify(unit.r10_bad));
  chk('R1 矛盾标注仍能检出', unit.r1_conflict === 1);
  chk('R1 同一区间但不同尺寸线位置不判重复', unit.r1_offset === 0 && unit.r1_vertOffset === 0,
      JSON.stringify({ horizontal: unit.r1_offset, vertical: unit.r1_vertOffset }));
  chk('R1 同一区间的真实重复标注仍能检出', unit.r1_same === 1, JSON.stringify({ same: unit.r1_same }));
  chk('R1 不同图层的同区间标注不判重复', unit.r1_layer === 0, JSON.stringify({ layer: unit.r1_layer }));
  chk('R2 尺寸链不闭合仍能检出', unit.r2_chain === 1);
  chk('R3 公差缺失仍能检出', unit.r3_noTol === 1);
  chk('R6 非标粗糙度仍能检出', unit.r6_ra >= 1);
  chk('R7 非规范材料写法仍能检出', unit.r7_mat >= 1);
  chk('R7 截图误报：JIS A6061-T6 不再告警', unit.r7_jisAlu === 0, JSON.stringify({ n: unit.r7_jisAlu }));
  chk('R7 JIS 铝系列 / 非 T 状态 11 项全部识别', unit.r7_jisAluSeries === 0, JSON.stringify({ unrecognized: unit.r7_jisAluSeries }));
  chk('R7 拼错牌号仍告警（防全放行）',
      unit.r7_badGrade >= 1 && unit.r7_badGrade2 >= 1 && unit.r7_jisBad >= 1,
      JSON.stringify({ l: unit.r7_badGrade, gr: unit.r7_badGrade2, a9999: unit.r7_jisBad }));
  chk('R5 基准重复仍能检出', unit.r5_datum >= 1);
  chk('R5 方框基准字母 B 被识别，分区字母 C-F 被排除',
      unit.r5_letters.includes('B') && !unit.r5_letters.includes('C') && unit.r5_zone,
      'letters=' + unit.r5_letters.join(','));
  chk('R5 块内方框基准字母也被识别', unit.r5_blockLetters.includes('B'),
      'blockLetters=' + unit.r5_blockLetters.join(','));
  chk('R11 铝/不锈钢/低碳钢与热处理矛盾能检出',
      unit.r11_aluHeat === 1 && unit.r11_ssHeat === 1 && unit.r11_lowCarbon === 1,
      JSON.stringify({ alu: unit.r11_aluHeat, ss: unit.r11_ssHeat, lc: unit.r11_lowCarbon }));
  chk('R11 不锈钢发黑能检出', unit.r11_ssBlack === 1);
  chk('R11 渗碳淬火 / 45 钢淬火不误报', unit.r11_carburized === 0 && unit.r11_45ok === 0,
      JSON.stringify({ carb: unit.r11_carburized, s45: unit.r11_45ok }));
  chk('R12 紧公差配粗粗糙度 → 警告，配细粗糙度 / 无粗糙度静默',
      unit.r12_bad === 1 && unit.r12_ok === 0 && unit.r12_nora === 0,
      JSON.stringify({ bad: unit.r12_bad, ok: unit.r12_ok, nora: unit.r12_nora }));
  chk('R12 IT6 配合代号能检出，半径 R5 不误判为 IT 等级',
      unit.r12_fit === 1 && unit.r12_radius === 0, JSON.stringify({ fit: unit.r12_fit, r: unit.r12_radius }));
  chk('R13 深孔 / 深螺纹能检出，常规孔与无深度静默',
      unit.r13_hole === 1 && unit.r13_thread === 1 && unit.r13_ok === 0 && unit.r13_nodepth === 0,
      JSON.stringify(unit));
  chk('R13 深径比 >10 升为警告', unit.r13_hard === 1);
  chk('R14 L 形轮廓内尖角能检出，矩形/图框层/已注明圆角均静默',
      unit.r14_L === 1 && unit.r14_rect === 0 && unit.r14_decl === 0 && unit.r14_layer === 0,
      JSON.stringify({ L: unit.r14_L, rect: unit.r14_rect, decl: unit.r14_decl, layer: unit.r14_layer }));
  chk('R14 开放线段拼环：L 形能检出，矩形/图框层/缺口不闭合/弧边均静默',
      unit.r14_loopL === 1 && unit.r14_loopRect === 0 && unit.r14_loopLayer === 0 &&
      unit.r14_loopOpen === 0 && unit.r14_loopArc === 0,
      JSON.stringify({ L: unit.r14_loopL, rect: unit.r14_loopRect, layer: unit.r14_loopLayer,
                       open: unit.r14_loopOpen, arc: unit.r14_loopArc }));
  chk('R14 样条作为曲边参与拼环，端点不误判尖角',
      unit.splineEdges === 6 && unit.r14_loopSpline === 0,
      JSON.stringify({ edges: unit.splineEdges, spl: unit.r14_loopSpline }));
  chk('视图布局 V1：两个分离几何簇识别为两个视图', unit.layout_views === 2, JSON.stringify({ views: unit.layout_views }));
  chk('视图布局 V1：不同视图实体不视为同一视图', unit.layout_cross === false, JSON.stringify({ cross: unit.layout_cross }));
  chk('视图布局 V1：标注归一化到最近几何视图', unit.layout_annA === true && unit.layout_annB === true, JSON.stringify({ a: unit.layout_annA, b: unit.layout_annB }));
  chk('基准识别：圆形符号能识别（含大一号圆），大圆里的字母不误判',
      unit.rDatumCircle === 1 && unit.rDatumBigCircle === 0 && unit.rDatumWideCircle === 1,
      JSON.stringify({ circle: unit.rDatumCircle, big: unit.rDatumBigCircle, wide: unit.rDatumWideCircle }));
  chk('R33 同图层孔间距过小仍能检出', unit.r33_sameLayerBad === 1, JSON.stringify({ bad: unit.r33_sameLayerBad }));
  chk('R33 同图层间距充足时静默', unit.r33_sameLayerOk === 0, JSON.stringify({ ok: unit.r33_sameLayerOk }));
  chk('R33 不同图层（不同视图）的孔不误报', unit.r33_diffLayerSilent === 0, JSON.stringify({ diffLayer: unit.r33_diffLayerSilent }));
  chk('R33 虚线/隐藏线图层的圆跳过', unit.r33_hiddenLayerSkip === 0, JSON.stringify({ hidden: unit.r33_hiddenLayerSkip }));
  chk('R33 极小圆（中心标记）跳过', unit.r33_tinyCircleSkip === 0, JSON.stringify({ tiny: unit.r33_tinyCircleSkip }));
  chk('R33 中心大孔 vs PCD 分布孔不误报（截图回归）', unit.r33_flangeNoFalsePositive === 0, JSON.stringify({ n: unit.r33_flangeNoFalsePositive }));
  chk('R33 多条孔引线标注下仍不误报', unit.r33_flangeMultiLabel === 0, JSON.stringify({ n: unit.r33_flangeMultiLabel }));
  chk('R33 异径孔不互比间距', unit.r33_mixedDiaSilent === 0, JSON.stringify({ n: unit.r33_mixedDiaSilent }));
  chk('R33 等径孔过近仍能检出（正例保护）', unit.r33_equalDiaBad === 1, JSON.stringify({ n: unit.r33_equalDiaBad }));
  chk('R34 穿过孔心的中心线不再产生 0.00mm 误报', unit.r34_centerline0 === 0, JSON.stringify({ centerline0: unit.r34_centerline0 }));
  chk('R34 中心线图层即使靠近孔边也跳过', unit.r34_centerLayer === 0, JSON.stringify({ centerLayer: unit.r34_centerLayer }));
  chk('R34 孔边距偏小（3.5-3.2=0.3 < 6.4）能检出 1 条', unit.r34_close === 1, JSON.stringify({ close: unit.r34_close }));
  chk('R34 孔边净距充足时不报警', unit.r34_ok === 0, JSON.stringify({ ok: unit.r34_ok }));
  chk('R34 问题项有 CIRCLE 实体定位', unit.r34_hasEnt === true, JSON.stringify({ hasEnt: unit.r34_hasEnt }));
  chk('R34 不同图层（不同视图）的孔和轮廓不误报', unit.r34_diffLayerSilent === 0, JSON.stringify({ diffLayer: unit.r34_diffLayerSilent }));
  chk('R34 极小圆（中心标记）跳过', unit.r34_tinyCircleSkip === 0, JSON.stringify({ tiny: unit.r34_tinyCircleSkip }));
  chk('R15 螺纹-底孔：匹配/通孔/无底孔静默，明显不符时报警',
      unit.r15_ok === 0 && unit.r15_bad === 1 && unit.r15_oversize === 0 &&
      unit.r15_pitch === 0 && unit.r15_nohole === 0,
      JSON.stringify({ ok: unit.r15_ok, bad: unit.r15_bad, oversize: unit.r15_oversize,
                       pitch: unit.r15_pitch, nohole: unit.r15_nohole }));
  chk('R16 倒角规范：单处无声明静默，≥2 处且无「未注倒角」时提示',
      unit.r16_none === 0 && unit.r16_one === 0 && unit.r16_two === 1 && unit.r16_decl === 0,
      JSON.stringify({ none: unit.r16_none, one: unit.r16_one, two: unit.r16_two, decl: unit.r16_decl }));
  chk('R17 焊缝规范：零散/无焊/有声明静默，≥2 处无声明时提示',
      unit.r17_none === 0 && unit.r17_one === 0 && unit.r17_two === 1 && unit.r17_decl === 0,
      JSON.stringify({ none: unit.r17_none, one: unit.r17_one, two: unit.r17_two, decl: unit.r17_decl }));
  chk('R18 沉头沉孔深度：有深度静默，缺深度（仅直径+角度）提示',
      unit.r18_none === 0 && unit.r18_ok === 0 && unit.r18_bad === 1 && unit.r18_deep === 0,
      JSON.stringify({ none: unit.r18_none, ok: unit.r18_ok, bad: unit.r18_bad, deep: unit.r18_deep }));
  chk('R19 配合代号：完整配合静默，单一要素提示，半径不误判',
      unit.r19_none === 0 && unit.r19_full === 0 && unit.r19_one === 1 && unit.r19_radial === 0,
      JSON.stringify({ none: unit.r19_none, full: unit.r19_full, one: unit.r19_one, radial: unit.r19_radial }));
  chk('R20 中心孔：完整静默，缺尺寸提示，仅型号也提示',
      unit.r20_none === 0 && unit.r20_ok === 0 && unit.r20_short === 1 && unit.r20_modelOnly === 1,
      JSON.stringify({ none: unit.r20_none, ok: unit.r20_ok, short: unit.r20_short, modelOnly: unit.r20_modelOnly }));
  chk('R21 形位公差带值：无关键词静默，缺带值提示，有带值静默；实体缺带值提示，无基准放过',
      unit.r21_none === 0 && unit.r21_textMiss === 1 && unit.r21_textOk === 0 &&
      unit.r21_entBad === 1 && unit.r21_entEmpty === 0,
      JSON.stringify({ none: unit.r21_none, textMiss: unit.r21_textMiss, textOk: unit.r21_textOk,
                       entBad: unit.r21_entBad, entEmpty: unit.r21_entEmpty }));
  chk('R22 图层命名：纯专业/纯默认都静默，混用提示',
      unit.r22_allPro === 0 && unit.r22_allDef === 0 && unit.r22_mixed === 1,
      JSON.stringify({ allPro: unit.r22_allPro, allDef: unit.r22_allDef, mixed: unit.r22_mixed }));
  chk('R23 形位公差基准：无关键词静默，文本缺基准提示，文本带基准静默；实体缺基准提示，实体带基准静默；直径尺寸不误判',
      unit.r23_none === 0 && unit.r23_textBad === 1 && unit.r23_textOk === 0 &&
      unit.r23_entBad === 1 && unit.r23_entOk === 0 &&
      unit.r23_dimNotGT === 0 && unit.r23_dimWithTol === 0,
      JSON.stringify({ none: unit.r23_none, textBad: unit.r23_textBad, textOk: unit.r23_textOk,
                       entBad: unit.r23_entBad, entOk: unit.r23_entOk,
                       dimNotGT: unit.r23_dimNotGT, dimWithTol: unit.r23_dimWithTol }));
  chk('R24 细牙螺纹底孔：粗牙静默，有底孔静默，无底孔提示',
      unit.r24_none === 0 && unit.r24_ok === 0 && unit.r24_bad === 1 && unit.r24_course === 0,
      JSON.stringify({ none: unit.r24_none, ok: unit.r24_ok, bad: unit.r24_bad, course: unit.r24_course }));
  chk('R25 重复段落：短句放过，相同长段提示，不同内容静默',
      unit.r25_none === 0 && unit.r25_two === 1 && unit.r25_diff === 0,
      JSON.stringify({ none: unit.r25_none, two: unit.r25_two, diff: unit.r25_diff }));
  chk('R25 方括号引用标签重复不误报', unit.r25_bracket === 0, JSON.stringify({ bracket: unit.r25_bracket }));
  chk('R25 不同位置的相同文本不误报', unit.r25_far === 0, JSON.stringify({ far: unit.r25_far }));
  chk('R25 同一位置的真实重复文本仍能检出', unit.r25_samePos === 1, JSON.stringify({ same: unit.r25_samePos }));
  chk('R25 同一位置但不同图层不误报', unit.r25_layer === 0, JSON.stringify({ layer: unit.r25_layer }));
  chk('工艺范围：未选择时只运行通用规则', unit.proc_none.length === 1 && unit.proc_none[0] === '重复标注', JSON.stringify(unit.proc_none));
  chk('工艺范围：CNC 规则仅在选择 CNC 后运行', unit.proc_cnc.includes('CNC-最小特征') && !unit.proc_cnc.includes('3D打印-最小孔径'), JSON.stringify(unit.proc_cnc));
  chk('工艺范围：3D 打印规则仅在选择 3D 打印后运行', unit.proc_print.includes('3D打印-最小孔径') && !unit.proc_print.includes('CNC-最小特征'), JSON.stringify(unit.proc_print));
  chk('工艺范围：激光切割规则仅在选择激光后运行', unit.proc_laser.includes('激光切割-开轮廓') && unit.proc_laser.includes('规范-最小边距'), JSON.stringify(unit.proc_laser));
  chk('工艺范围：钣金规则仅在选择钣金后运行', unit.proc_sheet.includes('钣金-孔到折弯距离') && unit.proc_sheet.includes('规范-最小边距'), JSON.stringify(unit.proc_sheet));
  chk('工艺范围：模具规则仅在选择模具后运行', unit.proc_mold.includes('注塑-倒扣') && !unit.proc_mold.includes('3D打印-最小孔径'), JSON.stringify(unit.proc_mold));
  chk('审图分类：设计问题归入图纸规范性审查', unit.cat_design === 'design', unit.cat_design);
  chk('审图分类：CNC 和螺纹规则归入可加工性审查', unit.cat_mfg === 'manufacturing' && unit.cat_thread === 'manufacturing', JSON.stringify({ cnc: unit.cat_mfg, thread: unit.cat_thread }));
  chk('审图分类：孔边距归入可加工性审查', unit.cat_minEdge === 'manufacturing', unit.cat_minEdge);
  chk('HTML 报告按设计/加工分类分组', unit.cat_report === true, String(unit.cat_report));
  chk('CSV 导出包含分类列和分类值', unit.cat_csv === true, String(unit.cat_csv));
  chk('模块分流：规范模块只含 drawing-standard', unit.mod_std === 2, JSON.stringify({ std: unit.mod_std }));
  chk('模块分流：可加工模块只含 manufacturability', unit.mod_mfg === 2, JSON.stringify({ mfg: unit.mod_mfg }));
  chk('模块分流：all 保留全量且两模块不丢不重', unit.mod_all === 4 && unit.mod_std + unit.mod_mfg === unit.mod_all, JSON.stringify({ all: unit.mod_all, std: unit.mod_std, mfg: unit.mod_mfg }));
  chk('模块派生：旧 category 正确映射到 reviewModule', unit.mod_derived === 'drawing-standard,manufacturability,drawing-standard,manufacturability', unit.mod_derived);
  chk('报告分别标注模块名且支持合并标注', unit.mod_reportStd && unit.mod_reportMerged, JSON.stringify({ std: unit.mod_reportStd, merged: unit.mod_reportMerged }));
  chk('R26 焊缝缺焊脚：无关键词静默，有数值静默，缺数值提示',
      unit.r26_none === 0 && unit.r26_ok === 0 && unit.r26_bad === 1,
      JSON.stringify({ none: unit.r26_none, ok: unit.r26_ok, bad: unit.r26_bad }));
  chk('R27 剖面标识：无 HATCH 静默，有 HATCH 无标记提示，有标记静默',
      unit.r27_noHatch === 0 && unit.r27_hatchNoMark === 1 && unit.r27_hatchWithMark === 0,
      JSON.stringify({ noHatch: unit.r27_noHatch, noMark: unit.r27_hatchNoMark, withMark: unit.r27_hatchWithMark }));
  chk('R28 形位公差带值笔误：正常静默，实体 0/负值报警，文本带 0 值报警',
      unit.r28_none === 0 && unit.r28_goodEnt === 0 && unit.r28_zeroEnt === 1 &&
      unit.r28_negEnt === 1 && unit.r28_badText === 1,
      JSON.stringify({ none: unit.r28_none, good: unit.r28_goodEnt,
                       zero: unit.r28_zeroEnt, neg: unit.r28_negEnt,
                       badText: unit.r28_badText, zeroText: unit.r28_zeroText }));
  chk('R29 配合代号脱离尺寸：无配合静默，带 Ø 静默，纯配合提示，带空格也提示',
      unit.r29_none === 0 && unit.r29_ok === 0 && unit.r29_bad === 1 && unit.r29_loose === 1,
      JSON.stringify({ none: unit.r29_none, ok: unit.r29_ok, bad: unit.r29_bad, loose: unit.r29_loose }));
  chk('R30 DIMENSION 图层颜色：默认层放过，专业层放过，中文"标注"层放过，中文"尺寸"层放过，前导空格层放过',
      unit.r30_zero === 0 && unit.r30_pro === 0 && unit.r30_cnLabel === 0 &&
      unit.r30_cnSize === 0 && unit.r30_proWs === 0,
      JSON.stringify({ zero: unit.r30_zero, pro: unit.r30_pro, cnLabel: unit.r30_cnLabel, cnSize: unit.r30_cnSize, proWs: unit.r30_proWs }));
  chk('R30 非专业层+白色提示，非专业层+非白色放过',
      unit.r30_bad === 1 && unit.r30_colorOk === 0,
      JSON.stringify({ bad: unit.r30_bad, colorOk: unit.r30_colorOk }));
  chk('R31 基准大小写：无基准符静默（合成环境跳过）',
      unit.r31_noMark === 0,
      JSON.stringify({ noMark: unit.r31_noMark }));

  // ---------- 真实图纸 ----------
  await p.setInputFiles('#fileInput', DWG);
  await p.waitForFunction(() => { try { return state.model && state.model.entities.length > 0; } catch (e) { return false; } }, { timeout: 60000 });
  const real = await p.evaluate(() => {
    const issues = window.CADReview.run();
    const nos = issues.map(i => i.no);
    // 仅供 REVIEW_DUMP 诊断：确认「技术要求」判定所依赖的文字规模
    const texts = window.CADReview._collectTexts(state.model);
    const textInfo = {
      total: texts.length,
      chinese: texts.filter(t => /[\u4e00-\u9fa5]/.test(t.text)).length,
      techBlock: texts.filter(t => /技术要求|技术条件|技术说明|图纸要求/.test(t.text)).length,
      heat: texts.filter(t => /热处理|淬火|调质|正火|退火|渗碳|氮化|HRC/i.test(t.text)).length,
      surface: texts.filter(t => /表面处理|镀|发黑|氧化|喷塑|喷漆/i.test(t.text)).length,
      blocks: Object.keys(state.model.blocks || {}).length,
      inserts: (state.model.entities || []).filter(e => e.type === 'INSERT').length,
    };
    const uniq = new Set(nos).size === nos.length;
    const seq = nos.slice().sort((x, y) => x - y).every((v, i) => v === i + 1);
    // 仅供 REVIEW_DUMP 诊断：定位每条问题的实体类型/图层/所属块/世界坐标
    const locs = [];
    for (const it of issues){
      const e = it.ent;
      if (!e){ locs.push({ no: it.no, ent: null }); continue; }
      function gv(ent, code){
        const gs = ent.groups || [];
        for (const g of gs) if (g[0] === code) return g[1];
        return null;
      }
      const c = window.CADReview._centerOf(e);
      locs.push({ no: it.no, type: e.type, layer: gv(e, 8), blk: window.CADReview._blkOfEnt(e),
                  x: Number(gv(e, 10)), y: Number(gv(e, 20)),
                  cx: c ? Math.round(c[0] * 100) / 100 : null,
                  cy: c ? Math.round(c[1] * 100) / 100 : null });
    }
    const html = window.CADReview._buildReportHTML(issues, '');
    // 诊断：顶层 INSERT 名称与「谁插入了排查块」的父块名（仅供 REVIEW_DUMP）
    const insertNames = [];
    for (const e of (state.model.entities || [])){
      if (e.type !== 'INSERT') continue;
      for (const g of (e.groups || [])) if (g[0] === 2){ insertNames.push(g[1]); break; }
    }
    const parents = {};
    const probe = ['SW_NOTE_1', 'Frame A3'];
    for (const k in (state.model.blocks || {})){
      for (const e of (state.model.blocks[k] || [])){
        if (e.type !== 'INSERT') continue;
        let nm = '';
        for (const g of (e.groups || [])) if (g[0] === 2){ nm = g[1]; break; }
        if (probe.indexOf(nm) >= 0) parents[nm] = k;
      }
    }
    const dm = window.CADReview._collectDatumMarks(state.model);
    const dmInfo = { letters: Array.from(dm.letters), zone: dm.zone, boxed: Array.from(dm.boxed) };
    const singleLetters = [];
    for (const e of (state.model.entities || [])){
      if (e.type !== 'TEXT' && e.type !== 'MTEXT' && e.type !== 'ATTRIB') continue;
      let raw = '';
      for (const g of (e.groups || [])) if (g[0] === 1){ raw = String(g[1]); break; }
      if (raw.trim().length > 2) continue;
      singleLetters.push({ type: e.type, raw: raw });
    }
    const blockProbe = {};
    for (const nm of ['123', '321']){
      const ents = (state.model.blocks || {})[nm] || [];
      const kinds = [];
      const txts = [];
      for (const e of ents){
        kinds.push(e.type);
        if (e.type === 'TEXT' || e.type === 'MTEXT' || e.type === 'ATTDEF' || e.type === 'ATTRIB'){
          for (const g of (e.groups || [])) if (g[0] === 1){ txts.push(String(g[1])); break; }
        }
      }
      blockProbe[nm] = { n: ents.length, kinds: kinds.slice(0, 40), txts: txts.slice(0, 10) };
    }
    const htmlNos = Array.from(html.matchAll(/<tr><td>(\d+)<\/td>/g)).map(m => +m[1]);
    const csv = window.CADReview._buildCSV(issues);
    // 诊断：R14 若是被「未注圆角」声明抑制，无声明时应有可报尖角
    const r14NoDecl = window.CADReview._rules.ruleSharpCorners(state.model, []).length;
    const r14InIssues = issues.some(i => i.rule === '工艺性-清角');
    const types = {};
    for (const e of (state.model.entities || [])) types[e.type] = (types[e.type] || 0) + 1;
    // 诊断：多段线漏斗（总数 → 闭合 → ≥5 点 → 面积达标）
    const pf = { total: 0, closed: 0, n5: 0, sized: 0, ns: {} };
    for (const e of (state.model.entities || [])){
      if (e.type !== 'LWPOLYLINE') continue;
      pf.total++;
      let flag = 0; const pts = []; let cur = null;
      for (const g of (e.groups || [])){
        if (g[0] === 70) flag = Number(g[1]);
        else if (g[0] === 10) cur = { x: Number(g[1]), y: null };
        else if (g[0] === 20 && cur){ cur.y = Number(g[1]); pts.push(cur); cur = null; }
      }
      const n = pts.length;
      pf.ns[n] = (pf.ns[n] || 0) + 1;
      if (n < 3) continue;
      const dup = pts[0].x === pts[n - 1].x && pts[0].y === pts[n - 1].y;
      if ((flag & 1) !== 1 && !dup) continue;
      pf.closed++;
      if (n >= 5) pf.n5++;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts){
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
      }
      if ((x1 - x0) * (y1 - y0) >= 1) pf.sized++;
    }
    const btypes = {};
    for (const k in (state.model.blocks || {})){
      for (const e of (state.model.blocks[k] || [])) btypes[e.type] = (btypes[e.type] || 0) + 1;
    }
    // 诊断：拼环漏斗（可拼边 → 闭环 → ≥5 点）+ 边图层分布
    const oe = window.CADReview._openEdges(state.model);
    const loopsAll = window.CADReview._assembleLoops(oe);
    const lp = {
      edges: oe.length, loops: loopsAll.length,
      n5: loopsAll.filter(l => l.pts.length >= 5).length,
      sizes: loopsAll.map(l => l.pts.length).sort((a, b) => a - b).join(','),
    };
    const layerCnt = {};
    function layOf(ent){
      for (const g of (ent.groups || [])) if (g[0] === 8) return String(g[1]);
      return '0';
    }
    for (const e of (state.model.entities || [])){
      if (e.type !== 'LINE' && e.type !== 'ARC' && e.type !== 'LWPOLYLINE') continue;
      const k = e.type + '|' + layOf(e);
      layerCnt[k] = (layerCnt[k] || 0) + 1;
    }
    // 诊断：0 顶点多段线的原始组码（判断是转换丢点还是解析丢点）
    const emptyPl = { no10: 0, bad10: 0, samples: [] };
    for (const e of (state.model.entities || [])){
      if (e.type !== 'LWPOLYLINE') continue;
      const gs = e.groups || [];
      let n10 = 0, bad = 0, n20 = 0, n90 = null, n70 = null;
      const raw = [];
      for (let i = 0; i < gs.length; i++){
        const g = gs[i];
        if (g[0] === 10){ n10++; if (typeof g[1] !== 'number' || !isFinite(g[1])) bad++; }
        else if (g[0] === 20) n20++;
        else if (g[0] === 90) n90 = g[1];
        else if (g[0] === 70) n70 = g[1];
        if (raw.length < 14) raw.push([g[0], typeof g[1] === 'string' ? 's:' + String(g[1]).slice(0, 16) : g[1]]);
      }
      if (n10 === 0) emptyPl.no10++;
      else if (bad > 0) emptyPl.bad10++;
      if ((n10 === 0 || bad > 0) && emptyPl.samples.length < 3){
        emptyPl.samples.push({ n10, bad, n20, n90, n70, raw });
      }
    }
    // 诊断：SPLINE / CIRCLE 规模（判断几何轮廓是否还有别的来源）
    const spl = { n: 0, closed: 0, ctrl: {}, sample: null };
    for (const e of (state.model.entities || [])){
      if (e.type !== 'SPLINE') continue;
      spl.n++;
      const gs = e.groups || [];
      const flag = Number((gs.find ? (gs.find(g => g[0] === 70) || []) : [])[1] || 0);
      if (flag & 1) spl.closed++;
      let nc = 0;
      for (let i = 0; i < gs.length; i++) if (gs[i][0] === 10) nc++;
      spl.ctrl[nc] = (spl.ctrl[nc] || 0) + 1;
      if (!spl.sample) spl.sample = gs.slice(0, 16).map(g => [g[0], typeof g[1] === 'string' ? 's:' + String(g[1]).slice(0, 12) : g[1]]);
    }
    let concaveAny = 0, concave90 = 0, concave90curved = 0;
    for (const l of loopsAll){
      const pts = l.pts, n = pts.length;
      if (n < 5) continue;
      let s = 0;
      for (let i = 0; i < n; i++){ const j = (i + 1) % n; s += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
      if (!s) continue;
      const sign = s > 0 ? 1 : -1;
      for (let i = 0; i < n; i++){
        const pre = (i - 1 + n) % n;
        const p0 = pts[pre], p1 = pts[i], p2 = pts[(i + 1) % n];
        const ax = p1.x - p0.x, ay = p1.y - p0.y;
        const bx = p2.x - p1.x, by = p2.y - p1.y;
        const cross = ax * by - ay * bx, dot = ax * bx + ay * by;
        if (cross * sign >= 0) continue;
        concaveAny++;
        const turn = Math.abs(Math.atan2(cross, dot) * 180 / Math.PI);
        if (turn >= 80 && turn <= 100){
          if (l.curved && (l.curved[pre] || l.curved[i])) concave90curved++;
          else concave90++;
        }
      }
    }
    return {
      r14NoDecl, r14InIssues, types, pf, btypes, lp, layerCnt,
      corner: { concaveAny, concave90, concave90curved }, emptyPl, spl,
      n: issues.length, uniq, seq, noMatch: htmlNos.join(',') === nos.join(','),
      csvRows: csv.split('\r\n').length - 1,
      has55: /审查项：70 条硬规则/.test(html),
      hasGeo: /几何轮廓：拼出 /.test(html),
      hasMarks: !!document.getElementById('rvMarkBtn'),
      rules: Array.from(new Set(issues.map(i => i.rule))),
      levels: issues.map(i => i.level),
      items: issues.map(i => ({ no: i.no, rule: i.rule, level: i.level, title: i.title, detail: i.detail })),
      locs,
      insertNames,
      dmInfo,
      singleLetters,
      blockProbe,
      parents,
      textInfo,
    };
  });
  const procUI = await p.evaluate(() => {
    const before = {
      chips: document.querySelectorAll('.rvProcChk').length,
      selected: window.CADReview.getProcesses(),
      summary: document.getElementById('rvProcessSummary')?.textContent || '',
    };
    window.CADReview.setProcesses(['cnc', 'print']);
    const afterSummary = document.getElementById('rvProcessSummary')?.textContent || '';
    window.CADReview.setProcesses([]);
    return { before, afterSummary };
  });
  chk('工艺选择界面提供 5 类加工工艺', procUI.before.chips === 5, JSON.stringify(procUI.before));
  chk('未选择工艺时明确提示仅通用规则', /仅通用图纸规范/.test(procUI.before.summary), procUI.before.summary);
  const catUI = await p.evaluate(() => ({
    buttons: document.querySelectorAll('.rvCatBtn').length,
    all: document.getElementById('rvCatAll')?.textContent,
    design: document.getElementById('rvCatDesign')?.textContent,
    mfg: document.getElementById('rvCatMfg')?.textContent,
    cards: document.querySelectorAll('.rvModuleCard').length,
    cardsHost: !!document.getElementById('rvModuleCards'),
    mfgCfg: !!document.getElementById('rvMfgCfg'),
    mergedBtn: !!document.getElementById('rvExpMerged'),
  }));
  chk('审图侧栏提供全部/设计/加工分类', catUI.buttons === 3 && catUI.all === '1' && catUI.design === '1' && catUI.mfg === '0', JSON.stringify(catUI));
  chk('侧栏模块卡片已下线，配置向导与合并导出保留', catUI.cards === 0 && !catUI.cardsHost && catUI.mfgCfg && catUI.mergedBtn, JSON.stringify({ cards: catUI.cards, cardsHost: catUI.cardsHost, mfgCfg: catUI.mfgCfg, mergedBtn: catUI.mergedBtn }));
  await p.click('.rvCatBtn[data-cat="manufacturing"]');
  const mfgVisible = await p.evaluate(() => document.querySelectorAll('.rvItem:not(.hide)').length);
  await p.click('.rvCatBtn[data-cat="design"]');
  const designVisible = await p.evaluate(() => document.querySelectorAll('.rvItem:not(.hide)').length);
  await p.click('.rvCatBtn[data-cat="all"]');
  chk('分类筛选可分别显示设计/加工结果', mfgVisible === 0 && designVisible === 1, JSON.stringify({ mfgVisible, designVisible }));
  chk('多工艺选择摘要正确更新', /CNC 加工/.test(procUI.afterSummary) && /3D 打印/.test(procUI.afterSummary), procUI.afterSummary);
  chk('真实图纸审查不报内部错误', real.n > 0 && !real.rules.includes('内部错误'), real.n + ' 条，涉及：' + real.rules.join('/'));
  // REVIEW_DUMP=1 时打印逐条明细，用于人工核对误报（默认关闭）
  if (process.env.REVIEW_DUMP){
    console.log('  文字统计 | ' + JSON.stringify(real.textInfo));
    real.items.forEach(it => console.log('  #' + it.no + ' [' + it.level + '] ' + it.rule +
      ' | ' + it.title + ' | ' + it.detail));
    real.locs.forEach(l => console.log('  定位 #' + l.no + ' | ' + JSON.stringify(l)));
    console.log('  INSERT 名称 | ' + JSON.stringify(real.insertNames));
    console.log('  排查块的父块 | ' + JSON.stringify(real.parents));
    console.log('  基准识别 | ' + JSON.stringify(real.dmInfo));
    console.log('  单字母 | ' + JSON.stringify(real.singleLetters));
    console.log('  R14 诊断 | 无圆角声明时可报=' + real.r14NoDecl + '，实际入库=' + real.r14InIssues +
      '，多段线漏斗=' + JSON.stringify(real.pf) + '，拼环漏斗=' + JSON.stringify(real.lp));
    console.log('  实体类型 | 顶层=' + JSON.stringify(real.types) + ' 块内=' + JSON.stringify(real.btypes));
    console.log('  边图层分布 | ' + JSON.stringify(real.layerCnt));
    console.log('  凹角统计 | ' + JSON.stringify(real.corner));
    console.log('  空多段线 | ' + JSON.stringify(real.emptyPl));
    console.log('  样条统计 | ' + JSON.stringify(real.spl));
    console.log('  插入块内容 | ' + JSON.stringify(real.blockProbe));
  }
  chk('编号唯一且连续', real.uniq && real.seq);
  chk('报告编号与条目编号一致', real.noMatch, '报告行数=' + real.noMatch);
  chk('CSV 行数与条目数一致', real.csvRows === real.n, real.csvRows + ' / ' + real.n);
  chk('报告标注 70 条规则', real.has55);
  chk('报告标注几何轮廓覆盖情况（拼环数/可判定数）', real.hasGeo && !!real.lp && real.lp.loops >= 0);
  chk('报告内含图面标记按钮', real.hasMarks);

  // ---------- 误报忽略与恢复 ----------
const ignoreTest = await p.evaluate(() => {
  const before = document.querySelectorAll('.rvItem').length;
  const btn = document.querySelector('.rvIgnore');
  if (!btn) return { before, after: before, stored: 0, restored: before };
  btn.click();
  const after = document.querySelectorAll('.rvItem').length;
  const stored = JSON.parse(localStorage.getItem('cad_review_ignored_v1') || '[]').length;
  window.CADReview.clearIgnored();
  window.CADReview.run();
  const restored = document.querySelectorAll('.rvItem').length;
  return { before, after, stored, restored };
});
chk('误报可忽略且持久化', ignoreTest.after < ignoreTest.before && ignoreTest.stored > 0, JSON.stringify(ignoreTest));
chk('已忽略问题可恢复', ignoreTest.restored === ignoreTest.before, JSON.stringify(ignoreTest));

// ---------- 图面标记 ----------
  const mark = await p.evaluate(async () => {
    const ov = document.getElementById('rvOverlay');
    return { before: !!ov };
  });
  chk('标记前无覆盖层', !mark.before);

  const painted = await p.evaluate(async () => {
    // 注入一个锚定在画布中心的测试问题，确保标记完全可见（真实问题的位置可能贴边）
    const cv = document.getElementById('cv');
    const w = cv.clientWidth, h = cv.clientHeight;
    const sx = state.view.scale;
    let best = null, bd = Infinity;
    for (const e of state.model.entities){
      if (e.type !== 'TEXT' && e.type !== 'MTEXT') continue;
      const x = parseFloat(getG(e, 10)), y = parseFloat(getG(e, 20));
      if (!(isFinite(x) && isFinite(y))) continue;
      const d = Math.hypot(x * sx + state.view.ox - w / 2, -y * sx + state.view.oy - h / 2);
      if (d < bd){ bd = d; best = e; }
    }
    if (best){
      const x = parseFloat(getG(best, 10)), y = parseFloat(getG(best, 20));
      state.view.ox = w / 2 - x * sx;
      state.view.oy = h / 2 + y * sx;
      if (typeof render === 'function') render();
      await new Promise(r => setTimeout(r, 250));
      const iss = window.CADReview.getIssues();
      iss.push({ no: iss.length + 1, rule: '图面标记测试', level: 'error',
                 msg: '测试标记点', detail: '验证绘制', ent: best });
    }
    window.CADReview.toggleMarks(true);
    window.CADReview._drawMarks();
    const ov = document.getElementById('rvOverlay');
    const img = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
    let n = 0;
    for (let i = 3; i < img.length; i += 4) if (img[i] > 0) n++;
    return {
      painted: n,
      sizeOk: ov.width === Math.round(cv.clientWidth * (state.dpr || 1)),
      pe: getComputedStyle(ov).pointerEvents,
      marking: window.CADReview.isMarking(),
    };
  });
  chk('标记层已绘制', painted.painted > 200, 'painted=' + painted.painted);
  chk('覆盖层尺寸与主画布一致', painted.sizeOk);
  chk('覆盖层不拦截鼠标', painted.pe === 'none');

  const follow = await p.evaluate(async () => {
    const ov = document.getElementById('rvOverlay');
    const grab = () => {
      const img = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
      let n = 0, sx = 0;
      for (let i = 0; i < img.length; i += 4){
        if (img[i + 3] > 0){ const k = i / 4; sx += k % ov.width; n++; }
      }
      return { n, cx: n ? sx / n : -1 };
    };
    const a = grab();
    state.view.ox += 20;
    if (typeof render === 'function') render();
    await new Promise(r => setTimeout(r, 400));
    const bx = grab();
    state.view.ox -= 20;
    if (typeof render === 'function') render();
    await new Promise(r => setTimeout(r, 300));
    return { a, bx };
  });
  chk('平移后标记跟随重绘', follow.bx.n > 0 && Math.abs((follow.bx.cx - follow.a.cx) - 20) < 3,
      JSON.stringify({ dx: follow.bx.cx - follow.a.cx }));

  const off = await p.evaluate(() => {
    window.CADReview.toggleMarks(false);
    const ov = document.getElementById('rvOverlay');
    const img = ov.getContext('2d').getImageData(0, 0, ov.width, ov.height).data;
    let n = 0;
    for (let i = 3; i < img.length; i += 4) if (img[i] > 0) n++;
    return { marking: window.CADReview.isMarking(), painted: n };
  });
  chk('关闭标记后清空覆盖层', !off.marking && off.painted === 0, JSON.stringify(off));

  chk('全程无 JS 错误', errs.length === 0, errs.slice(0, 2).join(' ; '));
  console.log('RESULT: ' + pass + ' pass, ' + fail + ' fail');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
