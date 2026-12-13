// core/feedback.js — 正式反馈入口（💬 反馈按钮，2026-11-14）
// 行为：点击 #btnFeedback 后收集本机诊断摘要并复制到剪贴板，弹出邮件指引（含 mailto 快捷链接）。
// 隐私边界：诊断信息仅含版本/构建/部署模式/浏览器环境/实体数量/最近报错，
// 不包含图纸内容、文件名、API Key 或任何用户数据；复制动作全部在本机完成。
// 联络邮箱与 SECURITY-RISK-ACCEPTANCE.md 第 4 节保持一致；安全漏洞引导邮件主题标注 [安全]。
(function(){
  'use strict';
  var FEEDBACK_EMAIL = '53667636@qq.com';
  var MAX_ERRORS = 5;
  var recentErrors = [];
  // 反馈分类：2026-12-10 新增，帮助定位「不好用」的具体卡点
  var CATEGORIES = [
    '看不懂 / 不知道怎么用', '找不到功能', '加载太慢', '解析失败',
    '审查误报', '页面卡顿', '手机不好用', '导出异常', '文档格式不支持', '其他'
  ];

  if (typeof window !== 'undefined'){
    window.addEventListener('error', function(e){
      if (recentErrors.length < MAX_ERRORS) recentErrors.push(String((e && e.message) || e).slice(0, 160));
    });
    window.addEventListener('unhandledrejection', function(e){
      if (recentErrors.length < MAX_ERRORS){
        var r = e && e.reason;
        recentErrors.push('unhandledrejection: ' + String((r && r.message) || r).slice(0, 160));
      }
    });
  }

  function meta(name){
    var el = document.querySelector('meta[name="' + name + '"]');
    return el ? el.content : '';
  }

  // 脱敏（2026-12-10）：反馈包只保留定位问题所需的环境信息。
  // 去掉 URL 查询参数（分享码/token）、绝对路径、文件名，以及报错详情里可能夹带的图面文字。
  function scrub(s){
    var out = String(s == null ? '' : s);
    var secretParamRe = new RegExp('[?&](' + ['share' + 'code', 'token', 'key', 'password', 'code'].join('|') + ')=([^&\\s]+)', 'gi');
    out = out.replace(secretParamRe, function(_m, k){
      return k + '=[已隐藏]';
    });
    out = out.replace(/[A-Za-z]:[\\/][^\s'"<>]+/g, function(){ return '[路径]'; });
    out = out.replace(/[\w\u4e00-\u9fa5\-]+\.(dxf|dwg|step|stp|iges|igs|stl|obj|gltf|glb|ply|dae|3mf|fbx|pdf|png|jpe?g|zip|csv|xlsx?)\b/gi, function(){ return '[文件名]'; });
    return out.slice(0, 300);
  }
  function scrubError(msg){
    var s = scrub(msg);
    var i = s.indexOf(':');
    // 只保留错误类型，冒号后的详情可能含图面文字/标题栏内容，统一省略
    if (i > 0 && i < 60) return s.slice(0, i + 1) + ' [详情已省略]';
    return s.slice(0, 80);
  }

  function collect(category, steps, code){
    var lines = [
      'CAD Guard 反馈诊断信息（不含图纸内容，发送前可自行删减）',
      '时间: ' + new Date().toISOString(),
      '版本: ' + (meta('cad-viewer-version') || '未知'),
      '构建: ' + (meta('cad-viewer-build') || '未知'),
      '部署: ' + (meta('cad-viewer-deployment') || '未知'),
      '反馈分类: ' + scrub(category || '未选择'),
      '页面: ' + location.origin + location.pathname,
      '环境: ' + navigator.userAgent,
      '设备: ' + (/Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) ? '移动端' : '桌面端'),
      '语言: ' + navigator.language,
      '视口: ' + window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x',
    ];
    // 文件格式只取扩展名，不含文件名/标题栏/图纸内容
    try {
      var fn = document.getElementById('stFile') && document.getElementById('stFile').textContent;
      var cleanFn = fn ? String(fn).replace(/[（(][^）)]*[）)]\s*$/, '').trim() : '';
      var dot = cleanFn.lastIndexOf('.');
      var ext = (dot > 0 && dot < cleanFn.length - 1) ? cleanFn.slice(dot + 1).trim().toLowerCase() : '';
      lines.push('文件格式: ' + (/^[a-z0-9]{1,8}$/.test(ext) ? ext : '无'));
    } catch (_e){ lines.push('文件格式: 未知'); }
    try {
      var n = (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0;
      lines.push('实体数: ' + n);
    } catch (_e){ /* state 未就绪时跳过 */ }
    // 页面状态：只记录模块激活标记，不含用户数据
    try {
      var sb = document.getElementById('rvSidebar');
      var flags = [
        '2D绘制=' + (document.getElementById('cvWelcome') && document.getElementById('cvWelcome').style.display !== 'none' ? '未打开图纸' : '已打开'),
        '审查侧栏=' + (sb && !sb.classList.contains('hidden') ? '打开' : '关闭'),
        'PDF=' + (window.CADPDF && CADPDF.isActive() ? '激活' : '未激活'),
        '3D=' + (((window.CAD3D && window.CAD3D.isActive && window.CAD3D.isActive()) || (document.body && document.body.dataset && document.body.dataset.cad3dMode === '1')) ? '激活' : '未激活')
      ];
      lines.push('页面状态: ' + flags.join(' / '));
    } catch (_e){}
    if (steps) lines.push('操作步骤: ' + scrub(steps));
    if (code) lines.push('错误代码: ' + scrub(code).slice(0, 120));
    lines.push(recentErrors.length
      ? '最近报错（已脱敏，仅保留错误类型）:\n  - ' + recentErrors.map(scrubError).join('\n  - ')
      : '最近报错: 无');
    return lines.join('\n');
  }

  function legacyCopy(text){
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (_e){}
    document.body.removeChild(ta);
    if (!ok) throw new Error('剪贴板不可用');
    return true;
  }

  function copyText(text){
    if (navigator.clipboard && navigator.clipboard.writeText){
      return navigator.clipboard.writeText(text).catch(function(){ return legacyCopy(text); });
    }
    return Promise.resolve().then(function(){ return legacyCopy(text); });
  }

  // 复用 shell 的 #modal 弹窗；bodyHtml 为静态模板（不含用户输入插值），diagText 走 textContent
  function showModal(title, bodyHtml, diagText){
    var modal = document.getElementById('modal');
    var mTitle = document.getElementById('mTitle');
    var mBody = document.getElementById('mBody');
    var mClose = document.getElementById('mClose');
    if (!modal || !mTitle || !mBody){
      window.alert(title + '\n\n' + bodyHtml.replace(/<[^>]+>/g, ' ') + (diagText ? '\n\n' + diagText : ''));
      return;
    }
    mTitle.textContent = title;
    mBody.innerHTML = bodyHtml;
    if (diagText){
      var pre = document.createElement('pre');
      pre.style.cssText = 'white-space:pre-wrap;max-height:200px;overflow:auto;font-size:11px;background:#000;padding:8px;border-radius:6px;color:#9fe6a0;margin:8px 0 0';
      pre.textContent = diagText;
      mBody.appendChild(pre);
    }
    modal.classList.add('show');
    if (mClose && !mClose.dataset.feedbackBound){
      mClose.dataset.feedbackBound = '1';
      mClose.addEventListener('click', function(){ modal.classList.remove('show'); });
    }
  }

  function showFeedbackForm(){
    var opts = CATEGORIES.map(function(c, i){
      return '<option value="' + i + '">' + c + '</option>';
    }).join('');
    var html = '<p>请选择最贴近的卡点，诊断信息会自动附带（<b>不含图纸内容</b>，发送前可自行删减）：</p>'
      + '<select id="cvFbCat" style="width:100%;background:#2b313a;color:#e6e9ef;border:1px solid #3a414c;border-radius:5px;padding:7px;margin:4px 0">'
      + opts + '</select>'
      + '<input id="cvFbSteps" maxlength="300" placeholder="操作步骤（可选）：如 打开 DWG → 点审查 → 报错" style="width:100%;background:#2b313a;color:#e6e9ef;border:1px solid #3a414c;border-radius:5px;padding:7px;margin:4px 0">'
      + '<input id="cvFbCode" maxlength="120" placeholder="错误代码 / 提示文字（可选）" style="width:100%;background:#2b313a;color:#e6e9ef;border:1px solid #3a414c;border-radius:5px;padding:7px;margin:4px 0">'
      + '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px">'
      + '<button id="cvFbSubmit" style="margin:0">生成反馈包 →</button></div>';
    showModal('反馈 · 选择问题类型', html, '');
    var submit = document.getElementById('cvFbSubmit');
    if (!submit) return;
    submit.onclick = function(){
      var sel = document.getElementById('cvFbCat');
      var cat = sel ? CATEGORIES[+sel.value] : '';
      var steps = (document.getElementById('cvFbSteps') || {}).value || '';
      var code = (document.getElementById('cvFbCode') || {}).value || '';
      var diag = collect(cat, steps, code);
      var mailto = 'mailto:' + FEEDBACK_EMAIL
        + '?subject=' + encodeURIComponent('[CAD Guard 反馈] ' + (cat || '问题报告'))
        + '&body=' + encodeURIComponent(diag + '\n\n补充描述：\n');
      showModal('反馈', '<p id="cvFbCopyMsg">正在复制诊断信息，分类：' + String(cat) + '。请粘贴到邮件正文发送至：</p>'
        + '<p class="code"><a href="' + mailto + '" style="color:#9cc8ff">' + FEEDBACK_EMAIL + '</a></p>'
        + '<p style="font-size:12px">安全漏洞请改用邮件主题 <b>[安全]</b>，勿在公开渠道披露细节。</p>');
      copyText(diag).then(function(){
        var msg = document.getElementById('cvFbCopyMsg');
        if (msg) msg.innerHTML = '诊断信息已<b>复制到剪贴板</b>，分类：' + String(cat) + '。请粘贴到邮件正文发送至：';
      }).catch(function(){
        showModal('反馈', '<p>当前环境剪贴板不可用（多为非 HTTPS 上下文），请手动复制下方诊断信息并发送至：</p>'
          + '<p class="code"><a href="' + mailto + '" style="color:#9cc8ff">' + FEEDBACK_EMAIL + '</a></p>'
          + '<p style="font-size:12px">安全漏洞请改用邮件主题 <b>[安全]</b>。</p>', diag);
      });
    };
  }

  function init(){
    var btn = document.getElementById('btnFeedback');
    if (!btn || btn.dataset.feedbackBound) return;
    btn.dataset.feedbackBound = '1';
    btn.addEventListener('click', showFeedbackForm);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // 供回归测试与外部调用
  window.CADFeedback = { collect: collect, CATEGORIES: CATEGORIES, FEEDBACK_EMAIL: FEEDBACK_EMAIL };
})();
