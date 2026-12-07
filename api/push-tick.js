// GET|POST /api/push-tick — chamado a cada ~5 min por um agendador externo.
// Autenticação: "Authorization: Bearer <CRON_SECRET>" (ou x-liskin-key).
import { route, getRedis, getWebPush, runTick } from './_lib.js';

export default route({ name: 'push-tick', methods: ['GET', 'POST'], auth: 'tick' }, async () => {
  const [redis, webpush] = await Promise.all([getRedis(), getWebPush()]);
  const { checked, sent, removed, errors } = await runTick({ redis, webpush });
  return { checked, sent, removed, errors };
});
