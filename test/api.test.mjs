// Testes das rotas com mocks (sem rede): node test/api.test.mjs
import assert from 'node:assert/strict';
import { _setDeps, _resetRateLimit, extractJson, normalizeFicha, safeEqual, validateSubscribeBody, subKey, SUBS_SET } from '../api/_lib.js';
import ai from '../api/ai.js';
import research, { _clearCache } from '../api/research.js';
import pushConfig from '../api/push-config.js';
import pushSubscribe from '../api/push-subscribe.js';
import pushTick from '../api/push-tick.js';

process.env.LISKIN_ACCESS_KEY = 'k-test';
process.env.CRON_SECRET = 'cron-test';
process.env.GEMINI_API_KEY = 'g-test';
process.env.VAPID_PUBLIC_KEY = 'PUB';

let n = 0;
const t = async (name, fn) => { _resetRateLimit(); await fn(); n++; console.log('ok -', name); };

function mock(method, body, headers = {}) {
  const req = { method, headers: { 'x-forwarded-for': '1.2.3.4', ...headers }, body, socket: {} };
  const res = {
    statusCode: 200, headers: {}, body: '', writableEnded: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(b) { this.body = b; this.writableEnded = true; },
  };
  return { req, res, json: () => JSON.parse(res.body) };
}
const call = async (h, method, body, headers) => { const m = mock(method, body, headers); await h(m.req, m.res); return m; };
const K = { 'x-liskin-key': 'k-test' };

// fetch simulado do Gemini
let gemCalls = [];
let gemReply;
globalThis.fetch = async (url, init) => {
  gemCalls.push({ url, init, body: JSON.parse(init.body) });
  return gemReply();
};
const okReply = (text, chunks) => () => ({
  ok: true, status: 200, headers: new Headers(),
  json: async () => ({ candidates: [{ content: { parts: [{ text }] }, groundingMetadata: chunks ? { groundingChunks: chunks } : undefined }] }),
});
const IMG = 'data:image/jpeg;base64,/9j/4AAQ';

await t('safeEqual', () => {
  assert.ok(safeEqual('abc', 'abc')); assert.ok(!safeEqual('abc', 'abd')); assert.ok(!safeEqual('', '')); assert.ok(!safeEqual('a', undefined));
});

await t('extractJson tolerante', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Segue: {"a":"}{","b":{"c":2}} fim'), { a: '}{', b: { c: 2 } });
  assert.equal(extractJson('sem json'), null);
});

await t('normalizeFicha: tipos, vazio->null, notFound', () => {
  const { ficha, notFound } = normalizeFicha({ name: 'X', brand: '', desc: '  ', actives: 'a; b', price: 12, found: true, imageUrl: 'ftp://x', benefits: [] }, { name: 'Y', brand: 'B' });
  assert.equal(ficha.name, 'X'); assert.equal(ficha.brand, 'B'); assert.equal(ficha.desc, null);
  assert.deepEqual(ficha.actives, ['a', 'b']); assert.equal(ficha.price, '12'); assert.equal(ficha.imageUrl, null);
  assert.ok(notFound.includes('desc') && notFound.includes('benefits') && !notFound.includes('imageUrl') && !notFound.includes('found'));
});

await t('auth: 401 sem chave / chave errada; 500 se servidor sem chave', async () => {
  assert.equal((await call(ai, 'POST', { messages: [{ role: 'user', content: 'oi' }] })).res.statusCode, 401);
  assert.equal((await call(ai, 'POST', { messages: [] }, { 'x-liskin-key': 'errada' })).res.statusCode, 401);
  const saved = process.env.LISKIN_ACCESS_KEY; delete process.env.LISKIN_ACCESS_KEY;
  assert.equal((await call(ai, 'POST', {}, K)).res.statusCode, 500);
  process.env.LISKIN_ACCESS_KEY = saved;
});

await t('método errado: 405', async () => assert.equal((await call(ai, 'GET', null, K)).res.statusCode, 405));

await t('ai: converte mensagens, imagens e devolve texto', async () => {
  gemCalls = []; gemReply = okReply('olá');
  const m = await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }], images: [IMG] }, K);
  assert.equal(m.res.statusCode, 200);
  assert.deepEqual(m.json(), { text: 'olá', sources: [] });
  const b = gemCalls[0].body;
  assert.deepEqual(b.contents.map((c) => c.role), ['user', 'model', 'user']);
  assert.equal(b.contents[2].parts[1].inlineData.mimeType, 'image/jpeg');
  assert.equal(gemCalls[0].init.headers['x-goog-api-key'], 'g-test');
  assert.ok(!gemCalls[0].url.includes('g-test'));
});

await t('ai: json:true usa responseMimeType; search ignora json e preenche sources', async () => {
  gemCalls = []; gemReply = okReply('{"x":1}');
  await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }], json: true }, K);
  assert.equal(gemCalls[0].body.generationConfig.responseMimeType, 'application/json');
  gemReply = okReply('texto', [{ web: { uri: 'https://a.com', title: 'A' } }, { web: { uri: 'https://a.com', title: 'A2' } }, { web: { uri: 'https://b.com' } }]);
  const m = await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }], json: true, search: true }, K);
  assert.deepEqual(gemCalls[1].body.tools, [{ google_search: {} }]);
  assert.equal(gemCalls[1].body.generationConfig, undefined);
  assert.deepEqual(m.json().sources, [{ title: 'A', url: 'https://a.com' }, { title: 'https://b.com', url: 'https://b.com' }]);
});

await t('ai: validações (última msg assistant, imagem inválida, role inválido)', async () => {
  assert.equal((await call(ai, 'POST', { messages: [{ role: 'assistant', content: 'x' }] }, K)).res.statusCode, 400);
  assert.equal((await call(ai, 'POST', { messages: [{ role: 'user', content: 'x' }], images: ['http://x'] }, K)).res.statusCode, 400);
  assert.equal((await call(ai, 'POST', { messages: [{ role: 'system', content: 'x' }] }, K)).res.statusCode, 400);
  const many = Array.from({ length: 51 }, () => ({ role: 'user', content: 'x' }));
  assert.equal((await call(ai, 'POST', { messages: many }, K)).res.statusCode, 400);
  assert.equal((await call(ai, 'POST', null, { ...K, 'content-length': String(7 * 1024 * 1024) })).res.statusCode, 413);
});

await t('ai: 429 do Gemini vira 429 rate_limited com Retry-After; 500 vira 502', async () => {
  gemReply = () => ({ ok: false, status: 429, headers: new Headers({ 'retry-after': '17' }), json: async () => ({}) });
  const m = await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }] }, K);
  assert.equal(m.res.statusCode, 429); assert.equal(m.json().error, 'rate_limited'); assert.equal(m.res.headers['retry-after'], '17');
  gemReply = () => ({ ok: false, status: 500, headers: new Headers(), json: async () => ({}) });
  assert.equal((await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }] }, K)).res.statusCode, 502);
});

await t('ai: rate limit por IP', async () => {
  gemReply = okReply('ok');
  let last;
  for (let i = 0; i < 31; i++) last = await call(ai, 'POST', { messages: [{ role: 'user', content: 'a' }] }, K);
  assert.equal(last.res.statusCode, 429); assert.ok(last.res.headers['retry-after']);
});

const FICHA = { ficha: { name: 'Sérum X', brand: 'Marca', category: '', desc: 'Um sérum.', actives: ['Niacinamida'], inci: 'Aqua, Niacinamide', price: null, officialSourceUsed: true, found: true }, notes: 'ok' };
await t('research: monta resposta, dedupe de requisições e cache', async () => {
  _clearCache(); gemCalls = [];
  gemReply = okReply('Aqui:\n```json\n' + JSON.stringify(FICHA) + '\n```', Array.from({ length: 10 }, (_, i) => ({ web: { uri: `https://s${i}.com`, title: `S${i}` } })));
  const body = { name: 'Sérum X', brand: 'Marca' };
  const [a, b] = await Promise.all([call(research, 'POST', body, K), call(research, 'POST', body, K)]);
  assert.equal(gemCalls.length, 1, 'duas requisições simultâneas -> 1 chamada');
  const r = a.json();
  assert.equal(a.res.statusCode, 200); assert.equal(r.ficha.category, null); assert.equal(r.sources.length, 8);
  assert.equal(r.verified, true); assert.ok(r.notFound.includes('category') && r.notFound.includes('price') && !r.notFound.includes('inci'));
  assert.ok(!Number.isNaN(Date.parse(r.checkedAt))); assert.equal(r.notes, 'ok');
  assert.deepEqual(b.json(), r);
  await call(research, 'POST', { name: ' sérum x ', brand: 'MARCA' }, K);
  assert.equal(gemCalls.length, 1, 'cache (case-insensitive)');
  await call(research, 'POST', { ...body, retry: true }, K);
  assert.equal(gemCalls.length, 2, 'retry ignora cache');
  const prompt = gemCalls[0].body.contents[0].parts[0].text;
  for (const s of ['site oficial', 'null', 'NÃO invente', 'versionNote', 'found=false']) assert.ok(prompt.includes(s), s);
  assert.deepEqual(gemCalls[0].body.tools, [{ google_search: {} }]);
});

await t('research: found=false / sem fontes => verified=false; imagem enviada; saída inválida => 502', async () => {
  _clearCache(); gemCalls = [];
  gemReply = okReply(JSON.stringify({ ficha: { found: false }, notes: 'candidatos: A, B' }));
  let m = await call(research, 'POST', { name: 'Y', brand: 'Z', image: IMG }, K);
  assert.equal(m.json().verified, false); assert.equal(m.json().ficha.name, 'Y');
  assert.equal(gemCalls[0].body.contents[0].parts[1].inlineData.data, '/9j/4AAQ');
  _clearCache(); gemReply = okReply('nada de json');
  assert.equal((await call(research, 'POST', { name: 'Q' }, K)).res.statusCode, 502);
  assert.equal((await call(research, 'POST', { name: '' }, K)).res.statusCode, 400);
  assert.equal((await call(research, 'POST', { name: 'a', image: 'x' }, K)).res.statusCode, 400);
});

await t('push-config público', async () => {
  const m = await call(pushConfig, 'GET', null);
  assert.deepEqual(m.json(), { publicKey: 'PUB' });
});

// Redis em memória
function fakeRedis() {
  const kv = new Map(), sets = new Map();
  return {
    kv, sets,
    async get(k) { return kv.has(k) ? structuredClone(kv.get(k)) : null; },
    async set(k, v, o) { if (o?.nx && kv.has(k)) return null; kv.set(k, v); return 'OK'; },
    async del(k) { return kv.delete(k) ? 1 : 0; },
    async sadd(s, v) { (sets.get(s) || sets.set(s, new Set()).get(s)).add(v); return 1; },
    async srem(s, v) { sets.get(s)?.delete(v); return 1; },
    async smembers(s) { return [...(sets.get(s) || [])]; },
  };
}
const SUB = { endpoint: 'https://push.example.com/abc', keys: { p256dh: 'BPk_-AA==', auth: 'au-th' } };
const REM = { am: { on: true, time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], msg: '' }, pm: { on: true, time: '21:30', days: [0, 2], msg: 'Sua noite, no seu ritmo.' } };

await t('validateSubscribeBody', () => {
  const ok = validateSubscribeBody({ subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo' });
  assert.ok(ok.ok);
  const bad = (patch) => validateSubscribeBody({ subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo', ...patch });
  assert.ok(!bad({ subscription: { ...SUB, endpoint: 'http://x.com' } }).ok);
  assert.ok(!bad({ subscription: { endpoint: SUB.endpoint, keys: { p256dh: 'x' } } }).ok);
  assert.ok(!bad({ tz: 'Xx/Yy' }).ok);
  assert.ok(!bad({ reminders: { ...REM, am: { ...REM.am, time: '25:00' } } }).ok);
  assert.ok(!bad({ reminders: { ...REM, am: { ...REM.am, days: [7] } } }).ok);
  assert.ok(!bad({ reminders: { ...REM, am: { ...REM.am, days: [1.5] } } }).ok);
  assert.ok(!bad({ reminders: { ...REM, pm: { ...REM.pm, msg: 'x'.repeat(141) } } }).ok);
});

const redis = fakeRedis();
const sent = [];
let sendImpl = async () => {};
const webpush = { sendNotification: async (s, p, o) => { sent.push({ s, p: JSON.parse(p), o }); return sendImpl(s); } };
_setDeps({ redis, webpush });

await t('push-subscribe: grava, valida, apaga', async () => {
  assert.equal((await call(pushSubscribe, 'POST', { subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo' })).res.statusCode, 401);
  assert.equal((await call(pushSubscribe, 'POST', { subscription: SUB, reminders: REM, tz: 'zz' }, K)).res.statusCode, 400);
  const m = await call(pushSubscribe, 'POST', { subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo' }, K);
  assert.equal(m.res.statusCode, 200);
  const key = subKey(SUB.endpoint);
  assert.ok(key.startsWith('liskin:sub:') && key.length === 'liskin:sub:'.length + 64);
  assert.ok(redis.sets.get(SUBS_SET).has(key)); assert.equal((await redis.get(key)).tz, 'America/Sao_Paulo');
  const d = await call(pushSubscribe, 'DELETE', { endpoint: SUB.endpoint }, K);
  assert.equal(d.res.statusCode, 200); assert.equal(await redis.get(key), null); assert.equal(redis.sets.get(SUBS_SET).size, 0);
});

await t('push-tick: auth, envio, deduplicação, mensagens, remoção em 410', async () => {
  await call(pushSubscribe, 'POST', { subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo' }, K);
  assert.equal((await call(pushTick, 'GET', null)).res.statusCode, 401);
  assert.equal((await call(pushTick, 'GET', null, { authorization: 'Bearer errado' })).res.statusCode, 401);
  const RealDate = Date;
  // segunda 2026-12-07 08:02 em SP = 11:02Z
  globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super('2026-12-07T11:02:00Z'); } static now() { return new RealDate('2026-12-07T11:02:00Z').getTime(); } };
  try {
    sent.length = 0;
    let m = await call(pushTick, 'GET', null, { authorization: 'Bearer cron-test' });
    assert.deepEqual(m.json(), { checked: 1, sent: 1, removed: 0, errors: 0 });
    assert.deepEqual(sent[0].p, { title: 'LISKIN', body: 'Hora da sua rotina da manhã.', url: '/#routine', tag: 'liskin-am' });
    m = await call(pushTick, 'POST', null, { authorization: 'Bearer cron-test' });
    assert.equal(m.json().sent, 0, 'dedupe no mesmo dia');
    assert.ok([...redis.kv.keys()].some((k) => /^liskin:sent:[0-9a-f]{64}:am:2026-12-07$/.test(k)));
    // falha temporária libera nova tentativa
    redis.kv.forEach((_, k) => k.startsWith('liskin:sent:') && redis.kv.delete(k));
    sendImpl = async () => { const e = new Error('x'); e.statusCode = 500; throw e; };
    m = await call(pushTick, 'GET', null, { 'x-liskin-key': 'k-test' });
    assert.deepEqual(m.json(), { checked: 1, sent: 0, removed: 0, errors: 1 });
    sendImpl = async () => { const e = new Error('gone'); e.statusCode = 410; throw e; };
    m = await call(pushTick, 'GET', null, { authorization: 'Bearer cron-test' });
    assert.equal(m.json().removed, 1); assert.equal(redis.sets.get(SUBS_SET).size, 0);
    sendImpl = async () => {};
    // noite (segunda 21:30 SP = 00:30Z de terça), msg personalizada
    await call(pushSubscribe, 'POST', { subscription: SUB, reminders: REM, tz: 'America/Sao_Paulo' }, K);
    const D2 = class extends RealDate { constructor(...a) { a.length ? super(...a) : super('2026-12-08T00:31:00Z'); } };
    globalThis.Date = D2;
    sent.length = 0;
    m = await call(pushTick, 'GET', null, { authorization: 'Bearer cron-test' });
    assert.equal(m.json().sent, 1); assert.equal(sent[0].p.body, 'Sua noite, no seu ritmo.'); assert.equal(sent[0].p.tag, 'liskin-pm');
  } finally { globalThis.Date = RealDate; }
});

console.log(`\n${n} grupos de testes passaram`);
