// POST /api/ai — proxy para o Gemini (chave só no servidor).
import { route, HttpError, callGemini } from './_lib.js';

const MAX_MESSAGES = 50;
const MAX_CHARS = 60000;
const MAX_IMAGES = 4;
const IMG_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

export default route(
  { name: 'ai', methods: ['POST'], auth: 'key', body: true, rate: [30, 60_000] },
  async ({ body }) => {
    const { messages, images, json, search } = body;
    if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) throw new HttpError(400, 'invalid_messages');
    const contents = [];
    for (const m of messages) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string' || !m.content || m.content.length > MAX_CHARS) {
        throw new HttpError(400, 'invalid_messages');
      }
      contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] });
    }
    if (contents[contents.length - 1].role !== 'user') throw new HttpError(400, 'last_message_must_be_user');

    if (images !== undefined) {
      if (!Array.isArray(images) || images.length > MAX_IMAGES) throw new HttpError(400, 'invalid_images');
      for (const img of images) {
        const m = typeof img === 'string' ? IMG_RE.exec(img) : null;
        if (!m) throw new HttpError(400, 'invalid_images');
        contents[contents.length - 1].parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
      }
    }

    const useSearch = search === true;
    const req = { contents };
    if (useSearch) req.tools = [{ google_search: {} }]; // com busca, devolve texto cru
    else if (json === true) req.generationConfig = { responseMimeType: 'application/json' };

    const { text, sources } = await callGemini(req);
    return { text, sources: useSearch ? sources : [] };
  }
);
