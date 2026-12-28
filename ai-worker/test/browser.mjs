// OPENROUTER_KEY=... node test/browser.mjs <folder for screenshots> [model]
// Opens the local pages in headless Chrome as if they were on info.oct7database.com, and
// answers the calls to the Worker with the Worker's own code. No server is started.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import worker from '../worker.js';

const out = path.resolve(process.argv[2]);
const env = { OPENROUTER_KEY: process.env.OPENROUTER_KEY, MODEL: process.argv[3] || 'openai/gpt-6-luna' };
const docs = path.join(import.meta.dirname, '../../docs');
const WORKER = 'https://oct7-ai.test.workers.dev/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.css': 'text/css' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const chrome = spawn('google-chrome', ['--headless=new', '--remote-debugging-port=0', '--no-first-run',
    '--user-data-dir=' + path.join(out, 'profile'), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const stop = setTimeout(() => { console.log('TIMEOUT'); chrome.kill(); process.exit(1); }, 75000);
const wsUrl = await new Promise(done => {
    let text = '';
    chrome.stderr.on('data', d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) done(m[0]); });
});
const ws = new WebSocket(wsUrl);
await new Promise(r => { ws.onopen = r; });
let id = 0;
const waiting = new Map();
const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    ws.send(JSON.stringify({ id: ++id, method, params, sessionId }));
    waiting.set(id, { ok, no, method });
});

async function serve(p, session) {
    const url = new URL(p.request.url);
    let status = 200, headers = [], body;
    if (url.href.startsWith(WORKER)) {
        const r = await worker.fetch(new Request(url, { method: p.request.method, headers: p.request.headers,
            body: p.request.method === 'POST' ? p.request.postData : undefined }), env);
        status = r.status;
        r.headers.forEach((value, name) => headers.push({ name, value }));
        body = Buffer.from(await r.arrayBuffer());
    } else {
        const file = path.join(docs, path.basename(url.pathname));
        if (fs.existsSync(file)) body = fs.readFileSync(file);
        else { status = 404; body = Buffer.from(''); }
        if (off.has(session) && url.pathname === '/ai_chat.js') body = Buffer.from(body.toString().replace(/const ENDPOINT = '[^']*'/, "const ENDPOINT = ''"));
        headers = [{ name: 'Content-Type', value: TYPES[path.extname(file)] || 'application/octet-stream' }];
    }
    await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: status, responseHeaders: headers,
        body: body.toString('base64') }, session);
}
const off = new Set();   // sessions that get the script with an empty ENDPOINT
const errors = [];
ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.error) w.no(new Error(w.method + ': ' + m.error.message)); else w.ok(m.result);
    } else if (m.method === 'Fetch.requestPaused') serve(m.params, m.sessionId).catch(err => console.log('serve', err.message));
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};

async function open(page, width, height, endpoint) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const s = (method, params) => send(method, params, sessionId);
    await s('Runtime.enable');
    await s('Page.enable');
    await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await s('Fetch.enable', { patterns: [{ urlPattern: 'https://info.oct7database.com/*' }, { urlPattern: WORKER + '*' }] });
    if (!endpoint) off.add(sessionId);
    if (endpoint) await s('Page.addScriptToEvaluateOnNewDocument', { source: `window.OCT7_AI_ENDPOINT = ${JSON.stringify(WORKER)};` });
    await s('Page.navigate', { url: 'https://info.oct7database.com/' + page });
    const run = async expression => (await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
    const until = async (expression, seconds) => {
        for (let i = 0; i < seconds * 4; i++) { if (await run(expression)) return true; await sleep(250); }
        return false;
    };
    const shot = async name => fs.writeFileSync(path.join(out, name), Buffer.from((await s('Page.captureScreenshot')).data, 'base64'));
    return { run, until, shot };
}
const ask = q => `(() => { document.getElementById('ai-open').click(); const t = document.querySelector('#ai-form textarea'); t.value = ${JSON.stringify(q)}; document.querySelector('#ai-form button').click(); })()`;
const answered = `!document.querySelector('#ai-form button').disabled`;
let bad = 0;
const check = (name, ok, more = '') => { if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + name, more); };

async function mapTest() {
    const p = await open('iron_swords_locations.html', 1200, 800, true);
    check('map: button', await p.until(`!!document.getElementById('ai-open')`, 15));
    await p.shot('map_closed.png');
    await p.run(ask('כמה חיילים נפלו ב-7 עד 9 באוקטובר 2023 בחזית עזה? תראה לי במפה'));
    check('map: answered', await p.until(answered, 40));
    const text = await p.run(`document.getElementById('ai-log').innerText`);
    check('map: number 254', /254/.test(text), '\n' + text.slice(-700));
    const chips = `[...document.querySelectorAll('#ai-log .ai-chip')].pop()`;
    await p.shot('map_answer.png');
    await p.run(`document.querySelector('#ai-head button[title="מידע"]').click()`);
    check('map: model and guide', await p.until(`/gpt-6-luna/.test(document.getElementById('ai-log').innerText) && !!document.querySelector('#ai-log a[href$="oct7database.md"]')`, 5));
    await p.shot('about_map.png');
    await p.run(`${chips}.click()`);
    await sleep(1500);
    check('map: filter applied', /254/.test(await p.run(`document.getElementById('counts').innerText`)),
        await p.run(`document.getElementById('counts').innerText + ' ' + decodeURIComponent(location.search).slice(0, 90)`));
    await p.shot('map_filtered.png');
}
async function tableTest() {
    const p = await open('table_en.html', 390, 800, true);
    check('table_en: button', await p.until(`!!document.getElementById('ai-open')`, 15));
    await p.run(ask('How many couples were both killed, in the whole war?'));
    check('table_en: answered', await p.until(answered, 40));
    const text = await p.run(`document.getElementById('ai-log').innerText`);
    check('table_en: number 99', /99/.test(text), '\n' + text.slice(-500));
    await p.shot('table_phone.png');
    await p.run(`document.querySelector('#ai-head button[title="About"]').click()`);
    check('table_en: model and guide', await p.until(`/gpt-6-luna/.test(document.getElementById('ai-log').innerText) && !!document.querySelector('#ai-log a[href$="oct7database.md"]')`, 5));
    await p.shot('about_phone.png');
}
async function fileTest() {
    const p = await open('table.html', 1200, 800, true);
    check('file: button', await p.until(`!!document.getElementById('ai-open')`, 15));
    await p.run(ask('תכין לי קובץ אקסל של כל השוטרים שנהרגו בשבעה באוקטובר, כולל מי שלא היו בתפקיד'));
    check('file: answered', await p.until(answered, 40));
    await p.shot('file_answer.png');
    const chip = `[...document.querySelectorAll('#ai-log .ai-chip')].find(b => b.textContent.includes('Excel'))`;
    check('file: 58 rows', /58/.test(await p.run(`${chip}?.textContent || ''`)), '\n' + (await p.run(`document.getElementById('ai-log').innerText`)).slice(-450));
    await p.run(`${chip}?.click()`);
    const saved = () => fs.readdirSync(out).find(f => /_58\.xlsx$/.test(f));
    for (let i = 0; i < 40 && !saved(); i++) await sleep(250);
    check('file: downloaded', !!saved(), saved());
}
async function nearTest() {
    const p = await open('iron_swords_locations.html', 1200, 800, true);
    check('near: button', await p.until(`!!document.getElementById('ai-open')`, 15));
    await p.run(ask('מי נרצח או נחטף ליד כרמל גת?'));
    check('near: answered', await p.until(answered, 40));
    const text = await p.run(`document.getElementById('ai-log').innerText`);
    check('near: names her mother', /כנרת/.test(text), '\n' + text.slice(-900));
    await p.run(`[...document.querySelectorAll('#ai-log .ai-chip')].pop().click()`);
    await sleep(2500);
    check('near: map opened there', /center=31\.425/.test(decodeURIComponent(await p.run('location.search'))), await p.run('location.search'));
    check('near: zoom 17', /zoom=17/.test(await p.run('location.search')));
    await p.shot('near_map.png');
}
async function offTest() {
    const p = await open('table.html', 1200, 800, false);
    await p.until(`document.readyState === 'complete'`, 15);
    await sleep(1000);
    check('no endpoint: no button', !(await p.run(`!!document.getElementById('ai-open')`)));
}
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out });
await Promise.all([mapTest(), tableTest(), fileTest(), nearTest(), offTest()].map(t => t.catch(e => { bad++; console.log('FAIL', e.message); })));
check('no script errors', !errors.length, errors.slice(0, 3).join(' | '));
clearTimeout(stop);
chrome.kill();
process.exit(bad ? 1 : 0);
