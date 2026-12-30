// Checks couple-log-shortcuts.json against what HTTP Shortcuts (v4.10.0) accepts on import:
// import_export/models/*.kt (field names and validate()), ImportMigrator.kt (version gate),
// ImportRepository.kt (enum parsing and defaults), variables/Variables.kt (keys and placeholders).
// Unknown field names are reported as errors because the app's JSON parser silently drops them.

import vm from 'node:vm';
import { shareTargets } from './hs-sim.mjs';

const APP_IMPORT_VERSION = 92; // ImportExport.VERSION in the app

const FIELDS = {
  base: ['version', 'compatibilityVersion', 'originDeviceId', 'createdAt', 'categories', 'variables', 'certificatePins', 'workingDirectories', 'title', 'globalCode', 'userAgent', 'defaultBrowser'],
  category: ['id', 'name', 'iconName', 'layoutType', 'alignment', 'background', 'hidden', 'hiddenLabels', 'scale', 'shortcutClickBehavior', 'sections', 'shortcuts'],
  shortcut: ['id', 'executionType', 'name', 'description', 'iconName', 'iconBackground', 'hidden', 'method', 'url', 'username', 'password', 'authToken', 'section', 'bodyContent', 'timeout', 'waitForInternet', 'acceptAllCertificates', 'certificateFingerprint', 'authentication', 'launcherShortcut', 'secondaryLauncherShortcut', 'quickSettingsTileShortcut', 'delay', 'repetitionInterval', 'networkPreference', 'requestBodyType', 'contentType', 'responseHandling', 'fileUploadOptions', 'confirmation', 'followRedirects', 'acceptCookies', 'keepConnectionOpen', 'protocolVersion', 'proxy', 'proxyHost', 'proxyPort', 'proxyUsername', 'proxyPassword', 'wifiSsid', 'clientCert', 'codeOnPrepare', 'codeOnSuccess', 'codeOnFailure', 'browserPackageName', 'excludeFromHistory', 'excludeFromFileSharing', 'runInForegroundService', 'runOnAppStart', 'wolMacAddress', 'wolPort', 'wolBroadcastAddress', 'headers', 'parameters'],
  responseHandling: ['actions', 'uiType', 'successOutput', 'failureOutput', 'contentType', 'charset', 'successMessage', 'includeMetaInfo', 'jsonArrayAsTable', 'monospace', 'fontSize', 'javaScriptEnabled', 'storeDirectoryId', 'storeFileName', 'replaceFileIfExists'],
  header: ['key', 'value'],
  variable: ['id', 'key', 'type', 'value', 'data', 'rememberValue', 'urlEncode', 'jsonEncode', 'title', 'message', 'isShareText', 'isShareTitle', 'isMultiline', 'isExcludeValueFromExport', 'isSecret'],
};
const ENUMS = {
  uiType: ['toast', 'notification', 'dialog', 'window'],
  successOutput: ['response', 'message', 'none'],
  failureOutput: ['detailed', 'simple', 'none'],
  method: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'TRACE'],
  variableType: ['constant', 'text', 'number', 'password', 'select', 'color', 'date', 'time', 'slider', 'toggle', 'increment', 'uuid', 'clipboard', 'timestamp'],
};
const UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const PLACEHOLDER_UUID_RE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-4[0-9A-Fa-f]{3}-[89ABab][0-9A-Fa-f]{3}-[0-9A-Fa-f]{12}$/;
const isId = (id) => id === undefined || id === null || UUID_RE.test(id) || /^-?\d+$/.test(String(id));

export function validateImport(raw) {
  const errors = [];
  const err = (m) => errors.push(m);
  let cfg;
  try { cfg = JSON.parse(raw); } catch (e) { return [`not valid JSON: ${e.message}`]; }
  const unknown = (obj, kind, where) => {
    for (const k of Object.keys(obj || {})) if (!FIELDS[kind].includes(k)) err(`${where}: unknown field "${k}" (the app would silently ignore it)`);
  };

  unknown(cfg, 'base', 'top level');
  if (!(Number.isInteger(cfg.version) && cfg.version > 1)) err('version must be an integer > 1');
  if (cfg.version > APP_IMPORT_VERSION && !(cfg.compatibilityVersion && cfg.compatibilityVersion <= APP_IMPORT_VERSION)) err('version is newer than the app understands');
  if (!Array.isArray(cfg.categories)) err('categories missing');
  if (/\bntn_[A-Za-z0-9]{10,}|\bsecret_[A-Za-z0-9]{10,}/.test(raw)) err('file looks like it contains a Notion token');

  const varIds = new Set(); const varKeys = new Set();
  for (const v of cfg.variables || []) {
    const w = `variable ${v.key}`;
    unknown(v, 'variable', w);
    if (!isId(v.id)) err(`${w}: invalid id`);
    if (!/^[A-Za-z0-9_]{1,30}$/.test(v.key || '')) err(`${w}: invalid key`);
    if (v.type && !ENUMS.variableType.includes(v.type)) err(`${w}: unknown type ${v.type}`);
    if (v.data !== undefined) { try { JSON.parse(v.data); } catch { err(`${w}: data is not JSON`); } }
    if (varIds.has(v.id)) err(`duplicate variable id ${v.id}`);
    if (varKeys.has(v.key)) err(`duplicate variable key ${v.key}`);
    varIds.add(v.id); varKeys.add(v.key);
  }
  const token = (cfg.variables || []).find((v) => v.key === 'notion_token');
  if (!token) err('notion_token variable missing');
  else {
    if (token.value) err('notion_token must have an empty value in the repo');
    if (token.isExcludeValueFromExport !== true) err('notion_token needs isExcludeValueFromExport, otherwise re-importing wipes the token on the phone');
  }

  const catIds = new Set(); const scIds = new Set();
  for (const c of cfg.categories || []) {
    const w = `category ${c.name}`;
    unknown(c, 'category', w);
    if (!isId(c.id)) err(`${w}: invalid id`);
    if (!c.name || !c.name.trim()) err(`${w}: missing name`);
    if (catIds.has(c.id)) err(`duplicate category id ${c.id}`);
    catIds.add(c.id);
    for (const s of c.shortcuts || []) {
      const ws = `shortcut ${s.name}`;
      unknown(s, 'shortcut', ws);
      if (!isId(s.id)) err(`${ws}: invalid id`);
      if (scIds.has(s.id)) err(`duplicate shortcut id ${s.id}`);
      scIds.add(s.id);
      if (!s.name || !s.name.trim()) err(`${ws}: missing name`);
      if ([...(s.name || '')].length > 50) err(`${ws}: name longer than 50 characters gets cut`);
      if ([...(s.description || '')].length > 200) err(`${ws}: description longer than 200 characters gets cut`);
      if (s.method && !ENUMS.method.includes(s.method)) err(`${ws}: unknown method`);
      if (!(s.timeout === undefined || s.timeout === 0 || (s.timeout >= 250 && s.timeout <= 86400000))) err(`${ws}: invalid timeout`);
      for (const h of s.headers || []) {
        unknown(h, 'header', `${ws} header`);
        if (!h.key || [...h.key].some((ch) => ch < '!' || ch > '~')) err(`${ws}: bad header name ${h.key}`);
        if (h.value && [...h.value].some((ch) => !((ch > '\u001f' || ch === '\t') && ch < '\u007f'))) err(`${ws}: bad character in header ${h.key}`);
      }
      const rh = s.responseHandling;
      if (!rh) err(`${ws}: no responseHandling, so the app shows the raw response in a full-screen window`);
      else {
        unknown(rh, 'responseHandling', `${ws} responseHandling`);
        for (const k of ['uiType', 'successOutput', 'failureOutput']) if (rh[k] !== undefined && !ENUMS[k].includes(rh[k])) err(`${ws}: responseHandling.${k}=${rh[k]} is not a value the app knows`);
        if (rh.successOutput !== 'none') err(`${ws}: successOutput must be "none" (otherwise Notion's JSON is shown after saving)`);
        if (rh.failureOutput !== 'none') err(`${ws}: failureOutput must be "none" (codeOnFailure explains errors instead of dumping JSON)`);
      }
      if (!s.codeOnFailure) err(`${ws}: codeOnFailure is empty, so a failed save would not be reported`);
      for (const [field, code] of [['codeOnPrepare', s.codeOnPrepare], ['codeOnSuccess', s.codeOnSuccess], ['codeOnFailure', s.codeOnFailure]]) {
        try { new vm.Script(code || ''); } catch (e) { err(`${ws}: ${field} has a syntax error: ${e.message}`); }
        for (const m of String(code || '').matchAll(/getVariable\(["']([^"']+)["']\)|setVariable\(["']([^"']+)["']/g)) {
          const k = m[1] || m[2];
          if (!varKeys.has(k) && !varIds.has(k)) err(`${ws}: ${field} uses unknown variable ${k}`);
        }
      }
      for (const text of [s.url, s.bodyContent, ...(s.headers || []).map((h) => h.value)]) {
        for (const m of String(text || '').matchAll(/\{\{([^{}]+)\}\}/g)) {
          const ref = m[1];
          if (!varIds.has(ref) && !varKeys.has(ref)) err(`${ws}: placeholder {{${ref}}} points to no variable`);
          if (UUID_RE.test(ref) && !PLACEHOLDER_UUID_RE.test(ref)) err(`${ws}: placeholder {{${ref}}} is not a v4-style UUID, the app would not replace it`);
        }
      }
    }
  }
  if (!errors.length) {
    const targets = shareTargets({ shortcuts: (cfg.categories || []).flatMap((c) => c.shortcuts || []), variables: cfg.variables || [] });
    if (targets.length !== 1) err(`exactly one shortcut should accept Maps shares, found ${targets.map((t) => t.name).join(', ') || 'none'}`);
  }
  return errors;
}
