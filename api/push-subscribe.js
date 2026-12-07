// POST /api/push-subscribe  — salva/atualiza assinatura + lembretes.
// DELETE /api/push-subscribe — remove (body {endpoint}).
import { route, HttpError, getRedis, validateSubscribeBody, validateEndpoint, subKey, SUBS_SET } from './_lib.js';

export default route(
  { name: 'push-subscribe', methods: ['POST', 'DELETE'], auth: 'key', body: true, rate: [30, 60_000] },
  async ({ req, body }) => {
    if (req.method === 'DELETE') {
      if (!validateEndpoint(body.endpoint)) throw new HttpError(400, 'invalid_endpoint');
      const redis = await getRedis();
      const key = subKey(body.endpoint);
      await redis.del(key);
      await redis.srem(SUBS_SET, key);
      return { ok: true };
    }
    const v = validateSubscribeBody(body);
    if (!v.ok) throw new HttpError(400, v.error);
    const redis = await getRedis();
    const key = subKey(v.value.subscription.endpoint);
    await redis.set(key, { ...v.value, updatedAt: new Date().toISOString() });
    await redis.sadd(SUBS_SET, key);
    return { ok: true };
  }
);
