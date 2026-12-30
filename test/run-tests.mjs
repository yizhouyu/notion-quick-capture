#!/usr/bin/env node
// Usage: node test/run-tests.mjs [path/to/shortcuts.json] [--trace]
// Runs the real scripts from the import file in a simulated HTTP Shortcuts app against a fake Notion.
// No network, no real token.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig, runShortcut } from './hs-sim.mjs';
import { validateImport } from './validate-import.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const trace = args.includes('--trace');
const file = args.find((a) => !a.startsWith('--')) || path.join(here, '..', 'couple-log-shortcuts.json');
const raw = readFileSync(file, 'utf8');
const config = loadConfig(raw);

const MAPS = 'https://maps.app.goo.gl/AbC123xyz';
const today = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();

// shorthand for what the user taps
const sel = (value) => ({ kind: 'selection', value });
const ok = { kind: 'confirm', value: true };
const no = { kind: 'confirm', value: false };
const prompt = (value) => ({ kind: 'prompt', value });
const typed = (value) => ({ kind: 'var:text', value });
const date = (value) => ({ kind: 'var:date', value });
const notNow = no; // "已记入 ✓ 打开 Notion 查看?" → Cancel

const scenarios = [
  // ---- 记一笔 from Google Maps share (title/text combos the share sheet can produce)
  { name: 'share: name + link in text, no title', share: { text: `Joe's Pizza\n${MAPS}` },
    answers: [sel('Restaurant'), sel('good'), prompt('饼底很脆'), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", tag: 'Restaurant', date: today, comments: '👍 推荐 · 饼底很脆', link: MAPS } } },
  { name: 'share: name in title, link-only text', share: { title: "Joe's Pizza", text: MAPS },
    answers: [sel('Restaurant'), sel('skip'), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", tag: 'Restaurant', comments: '', link: MAPS } } },
  { name: 'share: name in both title and text', share: { title: "Joe's Pizza", text: `Joe's Pizza\n${MAPS}` },
    answers: [sel('Restaurant'), sel('ok'), prompt(''), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", comments: '😐 一般', link: MAPS } } },
  { name: 'share: name, address line, link', share: { text: `Joe's Pizza\n7 Carmine St, New York, NY 10014\n${MAPS}` },
    answers: [sel('Restaurant'), sel('bad'), prompt(null), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", comments: '👎 不行', link: MAPS } } },
  { name: 'share: title ends with "- Google Maps"', share: { title: "Joe's Pizza - Google Maps", text: MAPS },
    answers: [sel('Restaurant'), sel('skip'), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", link: MAPS } } },
  { name: 'share: Chinese place name', share: { text: `鼎泰豐 (信義店)\n${MAPS}` },
    answers: [sel('Restaurant'), sel('skip'), ok, notNow],
    expect: { saved: { name: '鼎泰豐 (信義店)', link: MAPS } } },
  { name: 'share: one line with Chinese punctuation around the link', share: { text: `Joe's Pizza：${MAPS}。` },
    answers: [sel('Cafe'), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", tag: 'Cafe', link: MAPS } } },
  { name: 'share: long google.com/maps link', share: { text: "Joe's Pizza\nhttps://www.google.com/maps/place/Joe's+Pizza/@40.73,-74.00,17z/data=!3m1!4b1?entry=ttu" },
    answers: [sel('Restaurant'), sel('skip'), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", link: "https://www.google.com/maps/place/Joe's+Pizza/@40.73,-74.00,17z/data=!3m1!4b1?entry=ttu" } } },
  { name: 'share: link only, user types the name', share: { text: MAPS },
    answers: [prompt('Corner Bistro'), sel('Restaurant'), sel('skip'), ok, notNow],
    expect: { saved: { name: 'Corner Bistro', link: MAPS } } },
  { name: 'share: after saving, open the page in the Notion app', share: { text: `Joe's Pizza\n${MAPS}` }, notionAppInstalled: true,
    answers: [sel('Restaurant'), sel('skip'), ok, ok],
    expect: { saved: { name: "Joe's Pizza" }, opened: 'notion.id' } },
  // Without the Notion app, the app's own "Error: No app was found…" dialog appears (the page is already saved).
  // A JS try/catch cannot prevent it (checked on the emulator), so README says the Notion app is required.
  { name: 'share: open page without the Notion app → app error, page still saved', share: { text: `Joe's Pizza\n${MAPS}` }, notionAppInstalled: false,
    answers: [sel('Restaurant'), sel('skip'), ok, ok],
    expect: { saved: { name: "Joe's Pizza" }, appError: /No app was found that can open the URL https:\/\/www\.notion\.so\// } },
  { name: 'share: dropped at the preview', share: { text: `Joe's Pizza\n${MAPS}` },
    answers: [sel('Restaurant'), sel('skip'), no, sel('drop')],
    expect: { cancelled: true, toast: '已取消,未写入' } },

  // ---- 记一笔 opened from the home screen
  { name: 'manual: plain entry', shortcut: '记一笔',
    answers: [typed('看电影'), sel('Show'), ok, notNow],
    expect: { saved: { name: '看电影', tag: 'Show', date: today, comments: '', link: null } } },
  { name: 'manual: quotes, backslash, slash, newline-free text survive JSON encoding', shortcut: '记一笔',
    answers: [typed('Tom said "hi" \\ a/b'), sel('Social'), ok, notNow],
    expect: { saved: { name: 'Tom said "hi" \\ a/b', tag: 'Social' } } },
  { name: 'manual: edit the name at the preview', shortcut: '记一笔',
    answers: [typed('看电'), sel('Show'), no, sel('edit'), prompt('看电影'), ok, notNow],
    expect: { saved: { name: '看电影' } } },
  { name: 'manual: cancel the first input box', shortcut: '记一笔',
    answers: [typed(null)],
    expect: { cancelled: true } },
  { name: 'manual: cancel at the tag menu', shortcut: '记一笔',
    answers: [typed('看电影'), sel(null)],
    expect: { cancelled: true, toast: '已取消,未写入' } },
  { name: 'manual: blank input, then give up', shortcut: '记一笔',
    answers: [typed('   '), prompt(null), sel('drop')],
    expect: { cancelled: true, toast: '已取消,未写入' } },

  // ---- 补一笔 (pick a past date)
  { name: 'backfill: past date', shortcut: '补一笔',
    answers: [typed('露营'), date('2026-12-01'), sel('Outdoors'), ok, notNow],
    expect: { saved: { name: '露营', tag: 'Outdoors', date: '2026-12-01', link: null } } },
  { name: 'backfill: pasted Maps text keeps the link', shortcut: '补一笔',
    answers: [typed(`Joe's Pizza\n${MAPS}`), date('2026-11-20'), sel('Restaurant'), sel('good'), prompt(''), ok, notNow],
    expect: { saved: { name: "Joe's Pizza", date: '2026-11-20', comments: '👍 推荐', link: MAPS } } },
  { name: 'backfill: cancel the date picker', shortcut: '补一笔',
    answers: [typed('露营'), date(null)],
    expect: { cancelled: true } },
  { name: 'backfill: cancel the first input box', shortcut: '补一笔',
    answers: [typed(null)],
    expect: { cancelled: true } },
  { name: 'backfill: token rejected (401)', shortcut: '补一笔', token: '',
    answers: [typed('露营'), date('2026-12-01'), sel('Outdoors'), ok],
    expect: { failed: /「露营」没存上：.*401.*notion_token/ } },

  // ---- failures (记一笔, both entry points)
  { name: 'failure: phone offline', shortcut: '记一笔', notion: { networkError: 'Unable to resolve host "api.notion.com": No address associated with hostname' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /「看电影」没存上：连不上 Notion/ } },
  { name: 'failure: request timed out', shortcut: '记一笔', notion: { networkError: 'timeout' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /没存上：连 Notion 超时了，可能其实已经存上/ } },
  { name: 'failure: token missing on the phone (401)', share: { text: `Joe's Pizza\n${MAPS}` }, token: '',
    answers: [sel('Restaurant'), sel('skip'), ok],
    expect: { failed: /「Joe's Pizza」没存上：Notion 令牌无效或没填\(401\)/ } },
  { name: 'failure: wrong token (401)', shortcut: '记一笔', token: 'ntn_wrong',
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /401/ } },
  { name: 'failure: Notion rejects the content (400)', shortcut: '记一笔',
    notion: { status: 400, code: 'validation_error', message: 'Comments is not a property that exists.' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /没存上：Notion 不接受这条内容\(400\)：Comments is not a property that exists。$/ } },
  { name: 'failure: integration not connected (404)', shortcut: '记一笔', notion: { status: 404, code: 'object_not_found', message: 'Could not find database.' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /404.*Connections/ } },
  { name: 'failure: rate limited (429)', shortcut: '记一笔', notion: { status: 429, code: 'rate_limited', message: 'Rate limited.' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /429/ } },
  { name: 'failure: Notion down (503)', shortcut: '记一笔', notion: { status: 503, code: 'service_unavailable', message: 'Unavailable.' },
    answers: [typed('看电影'), sel('Show'), ok],
    expect: { failed: /服务器出错\(503\)/ } },
  { name: 'failure: HTML-looking name is shown as text', shortcut: '记一笔', notion: { networkError: 'timeout' },
    answers: [typed('<b>A&B</b>'), sel('Show'), ok],
    expect: { failed: /「&lt;b&gt;A&amp;B&lt;\/b&gt;」没存上/ } },
];

let failures = 0;
const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };

// 1. import format
const formatErrors = validateImport(raw);
if (formatErrors.length) { failures += 1; console.log('✗ import format'); for (const e of formatErrors) console.log(`    - ${e}`); }
else console.log('✓ import format matches what HTTP Shortcuts accepts');

// 2. flows
for (const s of scenarios) {
  problems.length = 0;
  let r;
  try {
    r = runShortcut(config, { shortcut: s.shortcut, share: s.share, answers: s.answers, notion: s.notion, token: s.token, notionAppInstalled: s.notionAppInstalled });
  } catch (e) {
    failures += 1; console.log(`✗ ${s.name}\n    - ${e.message}`); continue;
  }
  const ev = r.events;
  const shown = (t) => ev.filter((e) => e.type === t);
  const afterRequest = ev.slice(ev.findIndex((e) => e.type === 'request') + 1);

  // things that must never happen
  for (const w of [...shown('window'), ...shown('resultDialog')]) check(false, `app shows the raw ${w.kind} in a ${w.type}: ${String(w.text).slice(0, 120)}…`);
  for (const e of shown('errorDialog')) check(s.expect.appError?.test(e.message), `script crashed: ${e.message}`);
  if (s.expect.appError) check(shown('errorDialog').length === 1, 'expected the app\'s error dialog');
  for (const e of shown('shareChooser')) check(false, `share sheet asks which shortcut: ${e.targets.join(', ')}`);
  check(r.leftover.length === 0, `dialogs the user expected never came: ${JSON.stringify(r.leftover)}`);

  const x = s.expect;
  if (x.saved) {
    check(r.outcome === 'saved' || (x.appError && r.created), `expected a saved page, got ${r.outcome}`);
    const c = r.created;
    if (c) {
      const p = c.properties;
      const got = {
        name: p.Name?.title?.[0]?.text?.content,
        tag: p.Tags?.multi_select?.map((o) => o.name).join(','),
        date: p.Date?.date?.start,
        comments: (p.Comments?.rich_text || []).map((t) => t.text.content).join(''),
        link: c.children?.[0]?.paragraph?.rich_text?.[0]?.text?.link?.url ?? null,
      };
      for (const k of Object.keys(x.saved)) check(got[k] === x.saved[k], `${k}: expected ${JSON.stringify(x.saved[k])}, got ${JSON.stringify(got[k])}`);
    }
    const notices = afterRequest.filter((e) => ['toast', 'dialog', 'confirm'].includes(e.type));
    check(notices.length <= 1, `more than one notice after saving: ${JSON.stringify(notices)}`);
    if (x.opened) check(shown('openUrl').some((e) => e.app === x.opened && /^https:\/\/www\.notion\.so\//.test(e.url)), `page not opened in ${x.opened}`);
  }
  if (x.cancelled) {
    check(r.requests.length === 0, 'a request was sent although the user cancelled');
    if (x.toast) check(shown('toast').some((t) => t.message === x.toast), `missing toast "${x.toast}"`);
  }
  if (x.failed) {
    check(r.outcome === 'failed', `expected a failed save, got ${r.outcome}`);
    const dialogs = afterRequest.filter((e) => e.type === 'dialog');
    check(dialogs.length === 1, `expected exactly one error dialog, got ${dialogs.length}`);
    check(dialogs.some((d) => x.failed.test(d.message)), `error dialog text ${JSON.stringify(dialogs.map((d) => d.message))} does not match ${x.failed}`);
    check(!afterRequest.some((e) => e.type === 'toast' && /已记入/.test(e.message)), 'claims success after a failure');
  }

  if (problems.length) { failures += 1; console.log(`✗ ${s.name}`); for (const p of problems) console.log(`    - ${p}`); }
  else console.log(`✓ ${s.name}`);
  if (trace) for (const e of ev) console.log(`      ${e.type}: ${JSON.stringify(e.message ?? e.text ?? e.options ?? e.url ?? '').slice(0, 160)}`);
}

console.log(failures ? `\n${failures} failing` : `\nall ${scenarios.length + 1} checks passed`);
process.exit(failures ? 1 : 0);
