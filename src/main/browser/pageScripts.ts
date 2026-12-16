// Scripts injected into the sidebar browser's page with webContents.executeJavaScript().
// They are plain JavaScript strings on purpose: serialising bundled TypeScript functions with
// Function.prototype.toString() breaks when the bundler adds helpers.
//
// Every element the agent may act on gets a stable ref (data-wren-ref="e12"), shown in the
// snapshot. Tools then act by ref instead of by pixel, which is far more reliable.

const COMMON = String.raw`
var W = window.__wren || (window.__wren = { next: 1, refs: new Map() });
function wrenVisible(el) {
  if (!el || !el.getBoundingClientRect) return false;
  var r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  var s = getComputedStyle(el);
  if (s.visibility === 'hidden' || s.display === 'none' || parseFloat(s.opacity) === 0) return false;
  return true;
}
function wrenClean(t, max) {
  t = (t || '').replace(/\s+/g, ' ').trim();
  if (max && t.length > max) t = t.slice(0, max - 1) + '…';
  return t;
}
function wrenRef(el) {
  var r = el.getAttribute('data-wren-ref');
  if (!r) { r = 'e' + (W.next++); el.setAttribute('data-wren-ref', r); }
  W.refs.set(r, el);
  return r;
}
function wrenFind(ref) {
  var el = W.refs.get(ref);
  if (el && el.isConnected) return el;
  el = document.querySelector('[data-wren-ref="' + ref + '"]');
  if (el) { W.refs.set(ref, el); return el; }
  return null;
}
var INTERACTIVE_ROLES = { button:1, link:1, checkbox:1, radio:1, switch:1, tab:1, menuitem:1, menuitemcheckbox:1,
  menuitemradio:1, option:1, combobox:1, textbox:1, searchbox:1, slider:1, spinbutton:1, treeitem:1, listbox:1 };
function wrenRole(el) {
  var r = el.getAttribute('role');
  if (r) return r.split(' ')[0];
  var t = el.tagName.toLowerCase();
  if (t === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
  if (t === 'button' || t === 'summary') return 'button';
  if (t === 'select') return el.multiple ? 'listbox' : 'combobox';
  if (t === 'textarea') return 'textbox';
  if (t === 'img') return 'img';
  if (/^h[1-6]$/.test(t)) return 'heading';
  if (t === 'input') {
    var ty = (el.getAttribute('type') || 'text').toLowerCase();
    if (ty === 'checkbox' || ty === 'radio') return ty;
    if (ty === 'submit' || ty === 'button' || ty === 'reset' || ty === 'image') return 'button';
    if (ty === 'range') return 'slider';
    if (ty === 'number') return 'spinbutton';
    if (ty === 'search') return 'searchbox';
    return 'textbox';
  }
  if (el.isContentEditable) return 'textbox';
  return t;
}
function wrenName(el) {
  var v = el.getAttribute('aria-label');
  if (v) return wrenClean(v, 120);
  var lb = el.getAttribute('aria-labelledby');
  if (lb) {
    var parts = lb.split(/\s+/).map(function (id) { var n = document.getElementById(id); return n ? n.textContent : ''; });
    v = wrenClean(parts.join(' '), 120);
    if (v) return v;
  }
  if (el.labels && el.labels.length) return wrenClean(el.labels[0].textContent, 120);
  v = el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder');
  if (v) return wrenClean(v, 120);
  if (el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test(el.type)) return wrenClean(el.value, 120);
  return wrenClean(el.innerText || el.textContent, 120);
}
// Fill-only mode: does acting on this element submit, save or send something? Returns why, or ''.
// Over-matching is the safe side: a blocked click only means the user presses it themselves.
var WREN_SUBMIT_ZH = /提交|保存|发送|发布|批准|审批|通过|驳回|拒绝|删除|下单|支付|付款|转账|确认|确定|完成/;
var WREN_SUBMIT_EN = /\b(submit|save|send|post|publish|confirm|approve|reject|decline|delete|remove|pay|transfer|place order|checkout|check out|apply|create|update|finish)\b/i;
function wrenSubmitReason(el) {
  if (!el || el.nodeType !== 1) return '';
  var b = (el.closest && el.closest('button, input[type=submit], input[type=image], input[type=button], a[href], [role=button], [role=link], [role=menuitem]')) || el;
  var t = b.tagName.toLowerCase();
  if (t === 'input') {
    var ty = (b.getAttribute('type') || '').toLowerCase();
    if (ty === 'submit' || ty === 'image') return 'it submits its form';
  }
  if (t === 'button' && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit' && (b.form || b.getAttribute('form'))) {
    return 'it submits its form';
  }
  var role = wrenRole(b);
  if (role !== 'button' && role !== 'link' && role !== 'menuitem' && !b.hasAttribute('onclick')) return '';
  var n = wrenName(b);
  if (n && n.length <= 40 && (WREN_SUBMIT_ZH.test(n) || WREN_SUBMIT_EN.test(n))) return 'its label "' + n + '" reads as submitting, saving or sending';
  return '';
}
function wrenFieldValue(el) {
  var t = el.tagName.toLowerCase(), ty = (el.getAttribute('type') || '').toLowerCase();
  if (t === 'input' && (ty === 'checkbox' || ty === 'radio')) return el.checked ? 'checked' : 'unchecked';
  if (el.getAttribute('aria-checked')) return el.getAttribute('aria-checked') === 'true' ? 'checked' : 'unchecked';
  if (t === 'input' && ty === 'password') return el.value ? '••••' : '';
  if (t === 'select') return Array.prototype.map.call(el.selectedOptions || [], function (o) { return wrenClean(o.textContent, 80); }).join(', ');
  if (t === 'input' || t === 'textarea') return wrenClean(el.value, 300);
  return wrenClean(el.innerText || el.textContent, 300);
}
function wrenIsInteractive(el) {
  var t = el.tagName.toLowerCase();
  if (t === 'a' && el.hasAttribute('href')) return true;
  if (t === 'button' || t === 'select' || t === 'textarea' || t === 'summary') return true;
  if (t === 'input') return (el.getAttribute('type') || '').toLowerCase() !== 'hidden';
  var r = el.getAttribute('role');
  if (r && INTERACTIVE_ROLES[r.split(' ')[0]]) return true;
  if (el.isContentEditable && (!el.parentElement || !el.parentElement.isContentEditable)) return true;
  if (el.hasAttribute('onclick')) return true;
  var ti = el.getAttribute('tabindex');
  if (ti !== null && parseInt(ti, 10) >= 0) return true;
  return false;
}
`

/** Returns { url, title, snapshot, total, truncated, scroll } */
export function snapshotScript(opts: { offset?: number; maxChars?: number; fillOnly?: boolean }): string {
  return `(function (opts) {
${COMMON}
var LANDMARKS = { nav:'navigation', main:'main', header:'banner', footer:'contentinfo', form:'form', dialog:'dialog',
  aside:'complementary', table:'table', ul:'list', ol:'list' };
var SKIP = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, SVG:1, svg:1, HEAD:1, META:1, LINK:1 };
var lines = [];
var vh = window.innerHeight, vw = window.innerWidth;
function line(depth, s) { lines.push(new Array(depth + 1).join('  ') + '- ' + s); }
function offscreen(el) {
  var r = el.getBoundingClientRect();
  return r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw;
}
function directText(el) {
  var s = '';
  for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) s += n.nodeValue;
  return wrenClean(s, 300);
}
function walk(root, depth) {
  for (var el = root.firstElementChild; el; el = el.nextElementSibling) visit(el, depth);
  if (root.shadowRoot) for (var s = root.shadowRoot.firstElementChild; s; s = s.nextElementSibling) visit(s, depth);
}
function visit(el, depth) {
  if (SKIP[el.tagName]) return;
  if (el.getAttribute('aria-hidden') === 'true') return;
  if (el.id === '__wren_pick_overlay') return;
  if (!wrenVisible(el)) {
    // display:contents and zero-size wrappers can still hold visible children
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    walk(el, depth);
    return;
  }
  var tag = el.tagName.toLowerCase();
  var off = offscreen(el) ? ' (offscreen)' : '';
  if (wrenIsInteractive(el)) {
    var role = wrenRole(el);
    var s = role + ' "' + wrenName(el).replace(/"/g, "'") + '" [ref=' + wrenRef(el) + ']';
    if (tag === 'a' && el.getAttribute('href')) s += ' -> ' + wrenClean(el.getAttribute('href'), 100);
    if (tag === 'input' || tag === 'textarea') {
      var ty = (el.getAttribute('type') || '').toLowerCase();
      if (ty === 'checkbox' || ty === 'radio') s += el.checked ? ' [checked]' : ' [unchecked]';
      else if (ty !== 'password' && el.value) s += ' value="' + wrenClean(el.value, 80) + '"';
      else if (ty === 'password' && el.value) s += ' value="••••"';
    }
    if (tag === 'select' && el.selectedOptions && el.selectedOptions.length) {
      s += ' selected="' + wrenClean(el.selectedOptions[0].textContent, 60) + '"';
      var opts2 = Array.prototype.slice.call(el.options, 0, 25).map(function (o) { return wrenClean(o.textContent, 40); });
      s += ' options=[' + opts2.join(' | ') + (el.options.length > 25 ? ' | …' : '') + ']';
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') s += ' [disabled]';
    if (el.getAttribute('aria-expanded')) s += ' [expanded=' + el.getAttribute('aria-expanded') + ']';
    if (opts.fillOnly && wrenSubmitReason(el)) s += ' [submit: left to the user]';
    if (W.filled && W.filled[el.getAttribute('data-wren-ref')]) s += ' [filled by you]';
    line(depth, s + off);
    // links and buttons rarely hide more controls inside; still walk for menus and rich cards
    if (tag !== 'select' && tag !== 'input' && tag !== 'textarea') walk(el, depth + 1);
    return;
  }
  if (/^h[1-6]$/.test(tag)) { line(depth, 'heading[' + tag[1] + '] "' + wrenClean(el.innerText, 160) + '"' + off); return; }
  if (tag === 'img') { var alt = el.getAttribute('alt'); if (alt) line(depth, 'img "' + wrenClean(alt, 100) + '"' + off); return; }
  if (tag === 'iframe') { line(depth, 'iframe' + (el.title ? ' "' + wrenClean(el.title, 60) + '"' : '') + ' (contents not shown)' + off); return; }
  var lm = LANDMARKS[tag] || (el.getAttribute('role') && { navigation:1, main:1, dialog:1, alertdialog:1, form:1, search:1, banner:1, contentinfo:1 }[el.getAttribute('role')] ? el.getAttribute('role') : null);
  var dt = directText(el);
  if (dt && dt.length > 1) line(depth, 'text "' + dt.replace(/"/g, "'") + '"' + off);
  if (lm) {
    var label = el.getAttribute('aria-label');
    line(depth, lm + (label ? ' "' + wrenClean(label, 60) + '"' : '') + ':');
    walk(el, depth + 1);
  } else {
    walk(el, depth);
  }
}
walk(document.body, 0);
var all = lines.join('\\n');
var offset = opts.offset || 0, max = opts.maxChars || 24000;
var chunk = all.slice(offset, offset + max);
return {
  url: location.href, title: document.title, snapshot: chunk, total: all.length,
  truncated: offset + max < all.length,
  scroll: { y: Math.round(window.scrollY), height: document.documentElement.scrollHeight, viewport: vh }
};
})(${JSON.stringify(opts)})`
}

/** Scrolls the element into view and returns where to click, in viewport CSS pixels. */
export function pointForRefScript(ref: string): string {
  return `(function (ref) {
${COMMON}
var el = wrenFind(ref);
if (!el) return { error: 'No element with ref ' + ref + '. Take a new snapshot; the page may have changed.' };
el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
var r = el.getBoundingClientRect();
if (r.width <= 0 || r.height <= 0) return { error: 'Element ' + ref + ' is not visible.' };
var x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
var top = document.elementFromPoint(x, y);
var covered = !!(top && top !== el && !el.contains(top) && !(top.contains && top.contains(el)));
return { x: x, y: y, covered: covered, coveredBy: covered ? (top.tagName.toLowerCase() + (top.id ? '#' + top.id : '')) : null };
})(${JSON.stringify(ref)})`
}

/** Focuses an editable element (optionally selecting its content so typing replaces it). */
export function focusRefScript(ref: string, selectAll: boolean): string {
  return `(function (ref, selectAll) {
${COMMON}
var el = wrenFind(ref);
if (!el) return { error: 'No element with ref ' + ref + '. Take a new snapshot.' };
el.scrollIntoView({ block: 'center', behavior: 'instant' });
el.focus();
if (document.activeElement !== el && !el.contains(document.activeElement)) return { error: 'Element ' + ref + ' cannot take focus.' };
if (selectAll) {
  if (typeof el.select === 'function') el.select();
  else if (el.isContentEditable) { var rg = document.createRange(); rg.selectNodeContents(el); var s = getSelection(); s.removeAllRanges(); s.addRange(rg); }
}
return { ok: true, tag: el.tagName.toLowerCase() };
})(${JSON.stringify(ref)}, ${JSON.stringify(selectAll)})`
}

/** Fill-only mode: whether clicking this ref would submit, save or send. { reason, role } or { error }. */
export function submitReasonScript(ref: string): string {
  return `(function (ref) {
${COMMON}
var el = wrenFind(ref);
if (!el) return { error: 'No element with ref ' + ref + '. Take a new snapshot; the page may have changed.' };
return { reason: wrenSubmitReason(el), role: wrenRole(el) };
})(${JSON.stringify(ref)})`
}

/** Fill-only mode: whether the focused element would submit on Space. { reason } */
export const ACTIVE_SUBMIT_SCRIPT = `(function () {
${COMMON}
var el = document.activeElement;
return { reason: el && el !== document.body ? wrenSubmitReason(el) : '' };
})()`

/** Fill-only mode: remembers a field the agent changed and outlines it so the user can review it. */
export function markFilledScript(ref: string): string {
  return `(function (ref) {
${COMMON}
var el = wrenFind(ref);
if (!el) return { ok: false };
W.filled = W.filled || {};
W.filled[ref] = { name: wrenName(el), role: wrenRole(el) };
el.setAttribute('data-wren-filled', '');
el.style.setProperty('outline', '2px solid #f59e0b', 'important');
el.style.setProperty('outline-offset', '1px', 'important');
return { ok: true };
})(${JSON.stringify(ref)})`
}

/** Fill-only mode: the fields the agent changed on this page, with what they hold now. */
export const FILLED_FIELDS_SCRIPT = `(function () {
${COMMON}
var out = [];
var filled = W.filled || {};
Object.keys(filled).forEach(function (ref) {
  var el = wrenFind(ref);
  out.push({ ref: ref, name: filled[ref].name, role: filled[ref].role, value: el ? wrenFieldValue(el) : null });
});
return { url: location.href, title: document.title, fields: out };
})()`

export function selectOptionScript(ref: string, values: string[]): string {
  return `(function (ref, values) {
${COMMON}
var el = wrenFind(ref);
if (!el || el.tagName !== 'SELECT') return { error: 'Ref ' + ref + ' is not a <select>.' };
var picked = [];
for (var i = 0; i < el.options.length; i++) {
  var o = el.options[i];
  var hit = values.indexOf(o.value) >= 0 || values.indexOf(wrenClean(o.textContent)) >= 0;
  if (el.multiple) o.selected = hit; else if (hit && !picked.length) { el.selectedIndex = i; }
  if (hit) picked.push(wrenClean(o.textContent));
}
if (!picked.length) return { error: 'None of the values matched an option.' };
el.dispatchEvent(new Event('input', { bubbles: true }));
el.dispatchEvent(new Event('change', { bubbles: true }));
return { ok: true, selected: picked };
})(${JSON.stringify(ref)}, ${JSON.stringify(values)})`
}

export function scrollScript(direction: 'up' | 'down' | 'left' | 'right', amount: number, ref?: string): string {
  return `(function (dir, amount, ref) {
${COMMON}
var target = ref ? wrenFind(ref) : null;
if (ref && !target) return { error: 'No element with ref ' + ref };
var px = amount * 100;
var dx = dir === 'left' ? -px : dir === 'right' ? px : 0;
var dy = dir === 'up' ? -px : dir === 'down' ? px : 0;
if (target) target.scrollBy({ left: dx, top: dy, behavior: 'instant' }); else window.scrollBy({ left: dx, top: dy, behavior: 'instant' });
return { ok: true, y: Math.round(window.scrollY), height: document.documentElement.scrollHeight, viewport: window.innerHeight };
})(${JSON.stringify(direction)}, ${JSON.stringify(amount)}, ${JSON.stringify(ref ?? null)})`
}

export function pageTextScript(offset: number, maxChars: number): string {
  return `(function (offset, max) {
var t = (document.body && document.body.innerText) || '';
t = t.replace(/\\n{3,}/g, '\\n\\n');
return { url: location.href, title: document.title, text: t.slice(offset, offset + max), total: t.length, truncated: offset + max < t.length };
})(${JSON.stringify(offset)}, ${JSON.stringify(maxChars)})`
}

/**
 * Element picker: highlights the element under the pointer; a click resolves with its details,
 * Escape resolves with null. executeJavaScript() waits for the returned promise.
 */
export const PICKER_SCRIPT = `(function () {
${COMMON}
if (W.pickCancel) W.pickCancel();
return new Promise(function (resolve) {
  var box = document.createElement('div');
  box.id = '__wren_pick_overlay';
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #f97316;' +
    'background:rgba(249,115,22,.12);border-radius:3px;transition:all 40ms linear;display:none';
  var tag = document.createElement('div');
  tag.style.cssText = 'position:absolute;left:-2px;top:-22px;font:11px/18px -apple-system,sans-serif;color:#fff;' +
    'background:#f97316;padding:0 6px;border-radius:3px;white-space:nowrap;max-width:360px;overflow:hidden;text-overflow:ellipsis';
  box.appendChild(tag);
  document.documentElement.appendChild(box);
  var current = null;
  function target(e) {
    var path = e.composedPath ? e.composedPath() : [e.target];
    for (var i = 0; i < path.length; i++) if (path[i] && path[i].nodeType === 1) return path[i];
    return e.target;
  }
  function move(e) {
    var el = target(e);
    if (!el || el === box) return;
    current = el;
    var r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
    box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
    tag.textContent = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '  ' + wrenClean(wrenName(el), 50);
  }
  function selectorFor(el) {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    var parts = [];
    for (var n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 7; n = n.parentElement) {
      if (n.id && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1) { parts.unshift('#' + CSS.escape(n.id)); break; }
      var p = n.parentElement, part = n.tagName.toLowerCase();
      if (p) {
        var same = Array.prototype.filter.call(p.children, function (c) { return c.tagName === n.tagName; });
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
      }
      parts.unshift(part);
    }
    return parts.join(' > ');
  }
  function finish(value) {
    document.removeEventListener('mousemove', move, true);
    document.removeEventListener('click', click, true);
    document.removeEventListener('mousedown', swallow, true);
    document.removeEventListener('mouseup', swallow, true);
    document.removeEventListener('keydown', key, true);
    box.remove();
    W.pickCancel = null;
    resolve(value);
  }
  function swallow(e) { e.preventDefault(); e.stopPropagation(); }
  function click(e) {
    e.preventDefault(); e.stopPropagation();
    var el = current || target(e);
    var r = el.getBoundingClientRect();
    var attrs = {};
    ['id','class','name','type','href','src','alt','title','placeholder','role','aria-label','value','for','action','data-testid']
      .forEach(function (a) { var v = el.getAttribute(a); if (v) attrs[a] = wrenClean(v, 200); });
    var html = el.outerHTML || '';
    finish({
      ref: wrenRef(el), tag: el.tagName.toLowerCase(), role: wrenRole(el), name: wrenName(el),
      text: wrenClean(el.innerText || el.textContent, 1500), selector: selectorFor(el), attributes: attrs,
      outerHTML: html.length > 4000 ? html.slice(0, 4000) + '…' : html,
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      pageUrl: location.href, pageTitle: document.title
    });
  }
  function key(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); } }
  W.pickCancel = function () { finish(null); };
  document.addEventListener('mousemove', move, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', key, true);
});
})()`

export const PICK_CANCEL_SCRIPT = `(function(){ var W = window.__wren; if (W && W.pickCancel) W.pickCancel(); return true; })()`
