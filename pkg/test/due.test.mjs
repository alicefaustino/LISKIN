// Testes de isDue/dueInfo (node test/due.test.mjs)
import assert from 'node:assert/strict';
import { isDue, dueInfo } from '../api/_lib.js';

const SP = 'America/Sao_Paulo'; // UTC-3, sem horário de verão atualmente
const all = [0, 1, 2, 3, 4, 5, 6];
const r = (time, days = all, on = true) => ({ on, time, days, msg: '' });
// 2026-12-07 é segunda-feira
const at = (iso) => new Date(iso);
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('horário exato é devido', () => assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('08:00')), true));
t('5 min depois ainda na janela (N=6)', () => assert.equal(isDue(at('2026-12-07T11:05:59Z'), SP, r('08:00')), true));
t('6 min depois fora da janela', () => assert.equal(isDue(at('2026-12-07T11:06:00Z'), SP, r('08:00')), false));
t('1 min antes não é devido', () => assert.equal(isDue(at('2026-12-07T10:59:59Z'), SP, r('08:00')), false));
t('janela customizada (N=11)', () => assert.equal(isDue(at('2026-12-07T11:10:00Z'), SP, r('08:00'), 11), true));
t('lembrete desligado', () => assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('08:00', all, false)), false));
t('segunda = 0', () => {
  assert.equal(dueInfo(at('2026-12-07T11:00:00Z'), SP, r('08:00')).dow, 0);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('08:00', [0])), true);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('08:00', [1, 2, 3, 4, 5, 6])), false);
});
t('domingo = 6', () => assert.equal(dueInfo(at('2026-12-06T11:00:00Z'), SP, r('08:00')).dow, 6));
t('dias vazios nunca devido', () => assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('08:00', [])), false));
t('fuso: mesmo instante UTC, hora local diferente', () => {
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), 'UTC', r('08:00')), false);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), 'UTC', r('11:00')), true);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), 'Asia/Tokyo', r('20:00')), true);
});
t('virada de dia: 23:58 agendado, agora 00:02 local do dia seguinte', () => {
  const now = at('2026-12-08T03:02:00Z'); // terça 00:02 em SP
  const i = dueInfo(now, SP, r('23:58', [0]));        // agendado era segunda (0)
  assert.equal(i.due, true);
  assert.equal(i.date, '2026-12-07');
  assert.equal(isDue(now, SP, r('23:58', [1])), false); // terça não vale p/ o agendamento de segunda
});
t('virada de dia: 00:00 agendado, agora 00:03 do mesmo dia', () => {
  const i = dueInfo(at('2026-12-07T03:03:00Z'), SP, r('00:00', [0]));
  assert.equal(i.due, true);
  assert.equal(i.date, '2026-12-07');
});
t('virada de ano', () => {
  const i = dueInfo(at('2027-01-01T02:02:00Z'), SP, r('23:59', all)); // 31/12 23:02 local: falta ainda
  assert.equal(i.due, false);
  const j = dueInfo(at('2027-01-01T03:01:00Z'), SP, r('23:59', all)); // 00:01 de 01/01 local
  assert.equal(j.due, true);
  assert.equal(j.date, '2026-12-31');
});
t('fuso inválido e dados inválidos não quebram', () => {
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), 'Not/AZone', r('08:00')), false);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, r('8:00')), false);
  assert.equal(isDue('lixo', SP, r('08:00')), false);
  assert.equal(isDue(at('2026-12-07T11:00:00Z'), SP, null), false);
});
console.log(`\n${n} testes passaram`);
