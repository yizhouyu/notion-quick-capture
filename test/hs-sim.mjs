// A small stand-in for the HTTP Shortcuts app (Waboodoo/HTTP-Shortcuts, v4.10.0) plus a fake Notion API.
//
// It runs the real scripts from couple-log-shortcuts.json in the same order the app does
// (see activities/execute/Execution.kt and activities/execute/types/HttpExecutionType.kt in the app's source):
//   1. "Run before execution" script (codeOnPrepare)
//   2. resolve every variable the shortcut still needs (placeholders + getVariable('...') in all scripts)
//   3. send the HTTP request
//   4. success (2xx): codeOnSuccess, then show the response as configured in responseHandling
//      failure (4xx/5xx or network error): codeOnFailure, then show the error as configured in responseHandling
// Every dialog, toast and window the app would show is recorded as an event, so tests can check what the user sees.
// Nothing here talks to the network.

import vm from 'node:vm';

const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-4[0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$/;
const KEY_RE = /^[A-Za-z0-9_]{1,30}$/;
const PLACEHOLDER_RE = new RegExp(`\\{\\{(${UUID_RE.source.slice(1, -1)}|[0-9]+|[A-Za-z0-9_]{1,30})\\}\\}`, 'gi');
const JS_GETVAR_RE = /getVariable\(["']([A-Za-z0-9_]{1,30})["']\)/g;
const JS_GETVAR_ID_RE = /\/\*\[variable]\*\/"([^"]+)"\/\*\[\/variable]\*\//g;

export const NOTION_DB = 'e1a5ca1e-d63b-4931-b47e-7aea82a5b26d';
export const GOOD_TOKEN = 'ntn_test_only_not_a_real_token';

class UserCancel extends Error {} // the app's UserAbortException / CancellationException: stop silently
class ActionError extends Error {} // the app's ActionException (e.g. openUrl finds no app)

// org.json JSONObject.quote(), as used for variables with "jsonEncode": true (VariableManager.kt), minus the outer quotes.
export function javaJsonQuoteInner(s) {
  let out = '';
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if (ch === '"' || ch === '\\' || ch === '/') out += '\\' + ch;
    else if (ch === '\t') out += '\\t';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\f') out += '\\f';
    else if (c <= 0x1f || c === 0x2028 || c === 0x2029) out += '\\u' + c.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out;
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------------------------------------------------------------- fake Notion

let pageCounter = 0;

// Behaves like POST https://api.notion.com/v1/pages for the fields this tool uses.
export function fakeNotion(req, opts = {}) {
  const error = (status, code, message) => ({ status, body: JSON.stringify({ object: 'error', status, code, message }) });
  if (opts.networkError) return { networkError: opts.networkError };
  if (opts.status) return error(opts.status, opts.code || 'error', opts.message || 'Something went wrong.');
  if (req.url !== 'https://api.notion.com/v1/pages' || req.method !== 'POST') return error(400, 'invalid_request_url', 'Invalid request URL.');
  if (req.headers['Authorization'] !== `Bearer ${opts.token ?? GOOD_TOKEN}` || !/^Bearer \S+$/.test(req.headers['Authorization'] || '')) {
    return error(401, 'unauthorized', 'API token is invalid.');
  }
  if (!req.headers['Notion-Version']) return error(400, 'missing_version', 'Notion-Version header failed validation.');
  let body;
  try { body = JSON.parse(req.body); } catch { return error(400, 'invalid_json', 'Error parsing JSON body.'); }
  const bad = (m) => error(400, 'validation_error', `body failed validation: ${m}`);
  if (body?.parent?.database_id !== NOTION_DB) return error(404, 'object_not_found', 'Could not find database.');
  const p = body.properties || {};
  const known = new Set(['Name', 'Date', 'Tags', 'Comments']);
  for (const k of Object.keys(p)) if (!known.has(k)) return error(400, 'validation_error', `${k} is not a property that exists.`);
  const title = p.Name?.title;
  if (!Array.isArray(title) || title.length !== 1) return bad('body.properties.Name.title should be an array.');
  const t = title[0]?.text?.content;
  if (typeof t !== 'string' || t.length > 2000) return bad('body.properties.Name.title[0].text.content.length should be ≤ `2000`.');
  if (p.Date && !/^\d{4}-\d{2}-\d{2}$/.test(p.Date?.date?.start || '')) return bad('body.properties.Date.date.start should be a valid ISO 8601 date string.');
  for (const o of p.Tags?.multi_select || []) {
    if (typeof o.name !== 'string' || !o.name || o.name.includes(',') || o.name.length > 100) return bad('body.properties.Tags.multi_select[0].name is invalid.');
  }
  for (const r of p.Comments?.rich_text || []) {
    if (typeof r?.text?.content !== 'string' || r.text.content.length > 2000) return bad('body.properties.Comments.rich_text[0].text.content.length should be ≤ `2000`.');
  }
  if (body.children !== undefined && !Array.isArray(body.children)) return bad('body.children should be an array.');
  for (const b of body.children || []) {
    for (const r of b?.paragraph?.rich_text || []) {
      const link = r?.text?.link?.url;
      if (link !== undefined) {
        let ok = false;
        try { ok = /^https?:$/.test(new URL(link).protocol) && !/\s/.test(link); } catch { ok = false; }
        if (!ok) return bad(`Invalid URL for link.`);
      }
    }
  }
  pageCounter += 1;
  const id = `0000000${pageCounter}`.slice(-8) + '-aaaa-4bbb-8ccc-dddddddddddd';
  const slug = (t || 'Untitled').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Untitled';
  return {
    status: 200,
    body: JSON.stringify({ object: 'page', id, url: `https://www.notion.so/${slug}-${id.replace(/-/g, '')}`, properties: p }),
    created: body,
  };
}

// ---------------------------------------------------------------- the app

export function loadConfig(json) {
  const cfg = typeof json === 'string' ? JSON.parse(json) : json;
  const shortcuts = cfg.categories.flatMap((c) => c.shortcuts || []);
  return { cfg, shortcuts, variables: cfg.variables || [] };
}

function usedVariableRefs(sc) {
  const refs = new Set();
  const texts = [sc.url, sc.bodyContent, ...(sc.headers || []).map((h) => h.value)];
  for (const t of [...texts, sc.codeOnPrepare, sc.codeOnSuccess, sc.codeOnFailure]) {
    for (const m of String(t || '').matchAll(PLACEHOLDER_RE)) refs.add(m[1]);
  }
  for (const t of [sc.codeOnPrepare, sc.codeOnSuccess, sc.codeOnFailure]) {
    for (const m of String(t || '').matchAll(JS_GETVAR_RE)) refs.add(m[1]);
    for (const m of String(t || '').matchAll(JS_GETVAR_ID_RE)) refs.add(m[1]);
  }
  return refs;
}

// ShareUtil.isTextShareTarget: a shortcut receives shared text if it uses a share-text/share-title variable.
export function shareTargets(config) {
  const shareVars = config.variables.filter((v) => v.isShareText || v.isShareTitle);
  return config.shortcuts.filter((sc) => {
    const refs = usedVariableRefs(sc);
    return shareVars.some((v) => refs.has(v.id) || refs.has(v.key));
  });
}

/**
 * Run one shortcut.
 * @param config     result of loadConfig()
 * @param opts.shortcut   shortcut name
 * @param opts.share      {title?, text} when started from Android's share sheet
 * @param opts.answers    what the user taps, in order: [{kind, value}], kind in
 *                        prompt | confirm | selection | var:text | var:date
 * @param opts.notion     options for fakeNotion() ({networkError}, {status, message}, {token})
 * @param opts.token      value stored in the notion_token variable on the phone
 * @param opts.notionAppInstalled  whether openUrl(url, 'notion.id') finds the Notion app
 */
export function runShortcut(config, opts) {
  const events = [];
  const answers = [...(opts.answers || [])];
  const requests = [];
  const vars = config.variables;
  const stored = new Map(vars.map((v) => [v.id, v.value ?? '']));
  stored.set(vars.find((v) => v.key === 'notion_token')?.id, opts.token ?? GOOD_TOKEN);
  const resolved = new Map(); // variable id -> value for this execution
  const findVar = (keyOrId) => vars.find((v) => v.key === keyOrId || v.id === keyOrId);

  let sc = config.shortcuts.find((s) => s.name === opts.shortcut);
  if (opts.share) {
    const targets = shareTargets(config);
    if (targets.length !== 1) events.push({ type: 'shareChooser', targets: targets.map((t) => t.name) });
    sc = targets[0];
    if (!sc) throw new Error('no shortcut accepts shared text');
    // ShareViewModel.handleTextSharing
    const title = opts.share.title ?? '';
    const text = opts.share.text ?? '';
    for (const v of vars.filter((v) => v.isShareText || v.isShareTitle)) {
      resolved.set(v.id, v.isShareText && v.isShareTitle ? `${title} - ${text}` : v.isShareTitle ? title : text);
    }
  }
  if (!sc) throw new Error(`no shortcut named ${opts.shortcut}`);

  const ask = (kind, info) => {
    events.push({ type: kind, ...info });
    const a = answers.shift();
    if (!a) throw new Error(`unexpected ${kind} dialog: ${JSON.stringify(info)}`);
    if (a.kind !== kind) throw new Error(`expected the user to face "${a.kind}" but the app showed "${kind}": ${JSON.stringify(info)}`);
    return a.value;
  };

  const resolveVar = (v) => {
    if (resolved.has(v.id)) return resolved.get(v.id);
    let value;
    switch (v.type || 'constant') {
      case 'constant': value = stored.get(v.id) ?? ''; break;
      case 'text': value = ask('var:text', { title: v.title, message: v.message }); break;
      case 'date': value = ask('var:date', { title: v.title }); break;
      case 'timestamp': value = today(); break;
      default: throw new Error(`variable type ${v.type} not simulated`);
    }
    if (value === null || value === undefined) throw new UserCancel('variable dialog cancelled');
    resolved.set(v.id, String(value));
    return String(value);
  };

  // ScriptExecutor: host functions; a Kotlin-side exception sets lastException and surfaces in JS as a throw.
  // An ActionException (e.g. openUrl finds no app) cannot be caught by a JS try/catch in the real app: on the
  // emulator, `try { openUrl(url, 'notion.id') } catch (e) {...}` still ended with the app's "Error" dialog.
  // So after one, nothing else in the script reaches the user.
  let lastException = null;
  let fatal = null;
  const host = (fn) => (...args) => {
    if (fatal) throw new Error(fatal.message);
    try { return fn(...args); } catch (e) {
      lastException = e;
      if (e instanceof ActionError) fatal = e;
      if (e instanceof UserCancel) throw 'Error';
      throw new Error(e.message);
    }
  };
  const makeContext = (extra) => {
    const ctx = {
      getVariable: host((k) => { const v = findVar(k); if (!v) throw new Error(`Variable ${k} not found`); return resolveVar(v); }),
      setVariable: host((k, val) => { const v = findVar(k); if (!v) throw new Error(`Variable ${k} not found`); resolved.set(v.id, String(val)); if ((v.type || 'constant') === 'constant') stored.set(v.id, String(val)); }),
      prompt: host((message, prefill) => ask('prompt', { message, prefill })),
      confirm: host((message) => !!ask('confirm', { message })),
      showSelection: host((options, title) => {
        const r = ask('selection', { options: Array.isArray(options) ? [...options] : { ...options }, title });
        if (r !== null && !(Array.isArray(options) ? options.includes(r) : r in options)) throw new Error(`answer ${r} is not an option`);
        return r;
      }),
      showToast: host((message) => { if (String(message)) events.push({ type: 'toast', message: String(message) }); }),
      showDialog: host((message, title) => { if (String(message)) events.push({ type: 'dialog', message: String(message), title }); return { result: 'ok' }; }),
      alert: host((message) => { events.push({ type: 'dialog', message: String(message) }); }),
      openUrl: host((url, pkg) => {
        if (pkg === 'notion.id' && !opts.notionAppInstalled) throw new ActionError(`No app was found that can open the URL ${url}.`);
        events.push({ type: 'openUrl', url, app: pkg || 'browser' });
      }),
      abort: host(() => { throw new UserCancel('abort()'); }),
      ...extra,
    };
    return vm.createContext(ctx);
  };
  const runScript = (code, extra = {}) => {
    if (!code) return;
    lastException = null;
    fatal = null;
    try {
      vm.runInContext(code, makeContext(extra), { timeout: 2000 });
    } catch (e) {
      if (lastException instanceof UserCancel) throw lastException;
      if (e instanceof UserCancel) throw e;
      throw Object.assign(new Error(`script error: ${fatal ? fatal.message : (e && e.message || e)}`), { scriptError: true });
    }
    if (fatal) throw Object.assign(new Error(`script error: ${fatal.message}`), { scriptError: true });
  };

  const display = (rh, text, kind) => {
    const ui = rh?.uiType ?? 'window'; // ImportRepository default when responseHandling is missing
    events.push({ type: ui === 'window' ? 'window' : ui === 'dialog' ? 'resultDialog' : ui, text, kind });
  };

  let outcome = 'unknown';
  let created;
  try {
    runScript(sc.codeOnPrepare);
    for (const ref of usedVariableRefs(sc)) { const v = findVar(ref); if (v) resolveVar(v); }

    const subst = (s) => String(s || '').replace(PLACEHOLDER_RE, (m, ref) => {
      const v = findVar(ref);
      if (!v) return m;
      const val = resolveVar(v);
      return v.jsonEncode ? javaJsonQuoteInner(val) : val;
    });
    const req = {
      method: sc.method || 'GET',
      url: subst(sc.url),
      headers: Object.fromEntries((sc.headers || []).map((h) => [h.key, subst(h.value)])),
      body: subst(sc.bodyContent),
    };
    requests.push(req);
    events.push({ type: 'request' });
    const res = typeof opts.notion === 'function' ? opts.notion(req) : fakeNotion(req, { token: GOOD_TOKEN, ...(opts.notion || {}) });
    created = res.created;
    const rh = sc.responseHandling; // null when the import file has no responseHandling block
    const successOutput = rh?.successOutput ?? 'response';
    const failureOutput = rh?.failureOutput ?? 'detailed';
    const responseObj = res.networkError ? null : {
      body: res.body, statusCode: res.status, headers: { 'Content-Type': ['application/json'] }, cookies: {},
      getHeader: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : null), getCookie: () => null,
    };
    if (res.networkError || res.status >= 400) {
      outcome = 'failed';
      runScript(sc.codeOnFailure, { response: responseObj, networkError: res.networkError || `HTTP ${res.status}` });
      if (failureOutput !== 'none') {
        // ErrorFormatter.getPrettyError: status line, plus the response body unless "simple"
        const text = res.networkError ? `Error: ${res.networkError}` : `Error ${res.status}${failureOutput === 'detailed' ? `\n\n${res.body}` : ''}`;
        display(rh, text, 'error');
      }
    } else {
      outcome = 'saved';
      runScript(sc.codeOnSuccess, { response: responseObj });
      if (successOutput === 'response') display(rh, res.body, 'response');
      else if (successOutput === 'message') display(rh, rh.successMessage || `${sc.name} executed`, 'message');
    }
    return { outcome, events, requests, created: res.created, leftover: answers, stored };
  } catch (e) {
    if (e instanceof UserCancel) return { outcome: requests.length ? 'cancelled-after-request' : 'cancelled', events, requests, leftover: answers, stored };
    if (e.scriptError) { events.push({ type: 'errorDialog', message: e.message }); return { outcome: 'script-error', events, requests, created, leftover: answers, stored }; }
    throw e;
  }
}
