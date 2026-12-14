// POST /api/research — pesquisa de produto com Gemini + google_search.
import crypto from 'node:crypto';
import { route, HttpError, callGemini, extractJson, normalizeFicha } from './_lib.js';

const TTL_MS = 10 * 60 * 1000;
const MAX_CACHE = 200;
const cache = new Map();    // chave -> {at, value}
const inflight = new Map(); // chave -> Promise
const IMG_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

export function _clearCache() { cache.clear(); inflight.clear(); }

function buildPrompt({ name, brand, hasImage, categories }) {
  return `Você é um pesquisador de produtos de skincare/cosméticos. Pesquise na web (ferramenta de busca) o produto abaixo e devolva uma ficha factual.

PRODUTO PEDIDO
- Nome: ${JSON.stringify(name)}
- Marca: ${JSON.stringify(brand || '')}
${hasImage ? '- Há uma foto da embalagem anexada: LEIA PRIMEIRO o nome e a marca impressos na embalagem e use-os para confirmar/corrigir o pedido.\n' : ''}
REGRAS (obrigatórias)
1. Prioridade de fontes: (a) site oficial da marca / página oficial do produto; (b) fabricante; (c) distribuidores confiáveis; (d) bases de cosméticos. Marque officialSourceUsed=true somente se usou (a) ou (b).
2. Preencha SOMENTE o que encontrou explicitamente em alguma fonte. O que não achou deve ser null. Não deduza nem complete por conhecimento geral.
3. NÃO invente ingredientes, concentrações, preços ou instruções de uso.
4. Não atribua ao fabricante uma frequência de uso que não esteja publicada. Se não houver, freq = null.
5. Se as fontes divergirem, ou se houver versões/reformulações diferentes por país ou lote, descreva isso em versionNote (senão null).
6. Confira que marca E nome correspondem EXATAMENTE ao produto pedido. Se houver dúvida (produto parecido, linha diferente, outra marca), devolva found=false, ficha com campos null e liste os candidatos em "notes".
7. Textos curtos, em português do Brasil, neutros e sem promessas de resultado. Não use emojis.
${categories && categories.length ? `8. category deve ser exatamente um destes valores (ou null se nenhum servir): ${JSON.stringify(categories)}.\n` : ''}
FORMATO DE RESPOSTA: responda SOMENTE com um objeto JSON (sem markdown, sem texto fora do JSON), neste esquema:
{
  "ficha": {
    "name": string|null, "brand": string|null, "category": string|null,
    "desc": string|null,          // o que é o produto, 1-2 frases
    "purpose": string|null,       // para que serve segundo a fonte
    "actives": string[]|null,     // ingredientes ativos destacados na fonte
    "inci": string|null,          // lista INCI completa, como publicada
    "benefits": string[]|null,    // benefícios declarados pela fonte
    "usage": string|null,         // modo de uso publicado
    "freq": string|null,          // frequência publicada (ou null)
    "cautions": string[]|null,    // avisos/precauções publicados
    "incompat": string[]|null,    // incompatibilidades publicadas
    "size": string|null,          // volume/peso
    "price": string|null,         // preço com moeda e a fonte, se encontrado
    "imageUrl": string|null,      // URL https de imagem oficial do produto
    "versionNote": string|null,
    "officialSourceUsed": boolean,
    "found": boolean
  },
  "notes": string|null            // divergências entre fontes, candidatos se found=false, dúvidas
}`;
}

async function doResearch({ name, brand, image, categories }) {
  const parts = [{ text: buildPrompt({ name, brand, hasImage: !!image, categories }) }];
  if (image) {
    const m = IMG_RE.exec(image);
    parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
  }
  const { text, sources } = await callGemini({
    contents: [{ role: 'user', parts }],
    tools: [{ google_search: {} }],
    generationConfig: { temperature: 0.2 },
  });
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== 'object') throw new HttpError(502, 'invalid_model_output');
  const rawFicha = parsed.ficha && typeof parsed.ficha === 'object' ? parsed.ficha : parsed;
  const { ficha, notFound } = normalizeFicha(rawFicha, { name, brand });
  let notes = parsed.notes;
  if (Array.isArray(notes)) notes = notes.join('; ');
  notes = typeof notes === 'string' && notes.trim() ? notes.trim().slice(0, 2000) : null;
  const src = sources.slice(0, 8);
  return {
    ficha, sources: src, notFound,
    verified: ficha.found && src.length > 0,
    notes,
    checkedAt: new Date().toISOString(),
  };
}

export default route(
  { name: 'research', methods: ['POST'], auth: 'key', body: true, rate: [10, 60_000] },
  async ({ body }) => {
    const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const name = str(body.name, 200);
    const brand = str(body.brand, 120);
    if (!name) throw new HttpError(400, 'invalid_name');
    if (body.image !== undefined && body.image !== null && !(typeof body.image === 'string' && IMG_RE.test(body.image))) throw new HttpError(400, 'invalid_image');
    const image = body.image || null;
    let categories = null;
    if (body.categories !== undefined) {
      if (!Array.isArray(body.categories) || body.categories.length > 40 || !body.categories.every((c) => typeof c === 'string' && c.length <= 60)) throw new HttpError(400, 'invalid_categories');
      categories = body.categories;
    }
    const imgHash = image ? crypto.createHash('sha1').update(image).digest('hex').slice(0, 12) : '';
    const key = `${name.toLowerCase()}|${brand.toLowerCase()}|${imgHash}|${categories ? categories.join(',') : ''}`;
    const now = Date.now();

    if (body.retry !== true) {
      const hit = cache.get(key);
      if (hit && now - hit.at < TTL_MS) return hit.value;
      const pending = inflight.get(key);
      if (pending) return pending; // requisições idênticas compartilham a Promise
    }
    const p = doResearch({ name, brand, image, categories }).then((value) => {
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
      cache.set(key, { at: Date.now(), value });
      return value;
    }).finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
    inflight.set(key, p);
    return p;
  }
);
