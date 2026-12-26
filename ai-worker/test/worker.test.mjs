// node test/worker.test.mjs -- the Worker's refusals. Calls no outside service.
import worker from '../worker.js';
let sent = null, bad = 0;
let guide = () => new Response('GUIDE TEXT');
globalThis.fetch = async (url, o) => { if (url.endsWith('.md')) return guide(); sent = { url, body: JSON.parse(o.body), auth: o.headers.Authorization }; return Response.json({ choices: [{ message: { content: 'hi' } }] }); };
const env = { OPENROUTER_KEY: 'k', MODEL: 'm' }, site = 'https://info.oct7database.com';
const call = (body, { origin = site, method = 'POST', e = env } = {}) => worker.fetch(new Request('https://w.dev/', { method,
  headers: { Origin: origin }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), e);
const u = content => ({ messages: [{ role: 'user', content }] });
const is = (name, got, want) => { if (got !== want) { bad++; console.log('FAIL', name, got, want); } else console.log('ok  ', name); };
is('other site refused', (await call(u('a'), { origin: 'https://evil.com' })).status, 403);
is('preflight', (await call(null, { method: 'OPTIONS' })).status, 204);
is('GET refused', (await call(null, { method: 'GET' })).status, 405);
is('bad json', (await call('{')).status, 400);
is('system message refused', (await call({ messages: [{ role: 'system', content: 'x' }] })).status, 400);
is('long question refused', (await call(u('a'.repeat(1501)))).status, 400);
is('rate limit', (await call(u('a'), { e: { ...env, LIMITER: { limit: async () => ({ success: false }) } } })).status, 429);
is('nothing was sent so far', sent, null);
const r = await call({ ...u('שלום'), model: 'expensive', tools: [] });
is('good question', r.status, 200);
is('model cannot be changed by the caller', sent.body.model, 'm');
is('tools are the worker\'s own', sent.body.tools.length, 3);
is('CORS header', r.headers.get('Access-Control-Allow-Origin'), site);
is('key is not in the reply', (await r.text()).includes('Bearer'), false);
is('the guide is sent', sent.body.messages[0].content.includes('GUIDE TEXT'), true);
guide = () => { throw new Error('down'); };
is('answers without the guide', (await call(u('a'))).status, 200);
is('instructions are still sent', sent.body.messages[0].content.includes('RULES FOR COUNTING'), true);
process.exit(bad ? 1 : 0);
