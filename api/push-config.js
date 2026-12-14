// GET /api/push-config — chave pública VAPID (sem autenticação; é pública).
import { route, HttpError } from './_lib.js';

export default route({ name: 'push-config', methods: ['GET'], auth: 'none', rate: [60, 60_000] }, async () => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  if (!publicKey) throw new HttpError(500, 'server_not_configured');
  return { publicKey };
});
