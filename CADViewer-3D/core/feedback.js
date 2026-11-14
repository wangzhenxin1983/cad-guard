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

  function collect(){
    var lines = [
      'CAD Guard 反馈诊断信息（不含图纸内容，发送前可自行删减）',
      '时间: ' + new Date().toISOString(),
      '版本: ' + (meta('cad-viewer-version') || '未知'),
      '构建: ' + (meta('cad-viewer-build') || '未知'),
      '部署: ' + (meta('cad-viewer-deployment') || '未知'),
      '页面: ' + location.href,
      '环境: ' + navigator.userAgent,
      '语言: ' + navigator.language,
      '视口: ' + window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x',
    ];
    try {
      var n = (typeof state !== 'undefined' && state.drawables) ? state.drawables.length : 0;
      lines.push('实体数: ' + n);
    } catch (_e){ /* state 未就绪时跳过 */ }
    lines.push(recentErrors.length ? '最近报错:\n  - ' + recentErrors.join('\n  - ') : '最近报错: 无');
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

  function init(){
    var btn = document.getElementById('btnFeedback');
    if (!btn || btn.dataset.feedbackBound) return;
    btn.dataset.feedbackBound = '1';
    btn.addEventListener('click', function(){
      var diag = collect();
      var mailto = 'mailto:' + FEEDBACK_EMAIL
        + '?subject=' + encodeURIComponent('[CAD Guard 反馈] 问题报告')
        + '&body=' + encodeURIComponent(diag + '\n\n问题描述：\n');
      copyText(diag).then(function(){
        showModal('反馈', '<p>诊断信息已<b>复制到剪贴板</b>，请粘贴到邮件正文发送至：</p>'
          + '<p class="code"><a href="' + mailto + '" style="color:#9cc8ff">' + FEEDBACK_EMAIL + '</a></p>'
          + '<p style="font-size:12px">安全漏洞请改用邮件主题 <b>[安全]</b>，勿在公开渠道披露细节。</p>');
      }).catch(function(){
        showModal('反馈', '<p>当前环境剪贴板不可用（多为非 HTTPS 上下文），请手动复制下方诊断信息并发送至：</p>'
          + '<p class="code"><a href="' + mailto + '" style="color:#9cc8ff">' + FEEDBACK_EMAIL + '</a></p>'
          + '<p style="font-size:12px">安全漏洞请改用邮件主题 <b>[安全]</b>。</p>', diag);
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // 供回归测试与外部调用
  window.CADFeedback = { collect: collect, FEEDBACK_EMAIL: FEEDBACK_EMAIL };
})();
