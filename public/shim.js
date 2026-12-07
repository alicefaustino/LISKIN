/* LISKIN shim: fornece window.claude fora do Claude, apontando para /api (mesma origem). */
(function () {
  'use strict';
  var mem = {};
  function ls(op, k, v) {
    try {
      if (op === 'get') return window.localStorage.getItem(k);
      if (op === 'set') return window.localStorage.setItem(k, v);
      if (op === 'del') return window.localStorage.removeItem(k);
    } catch (e) { /* storage indisponível: usa memória */ }
    if (op === 'get') return mem[k] == null ? null : mem[k];
    if (op === 'set') mem[k] = v; else delete mem[k];
    return null;
  }

  // Chave de acesso (segredo compartilhado simples)
  window.LISKIN_KEY = {
    get: function () { return ls('get', 'liskin_key') || ''; },
    set: function (v) { if (v) ls('set', 'liskin_key', String(v).trim()); else ls('del', 'liskin_key'); }
  };

  if (window.claude) return; // dentro do Claude: não faz nada
  window.LISKIN_API = '';

  function fail(code, message) { return { code: code, message: message || code }; }

  function toDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(fail('unavailable', 'Falha ao ler imagem')); };
      r.readAsDataURL(blob);
    });
  }

  function toMessages(input) {
    if (typeof input === 'string') return [{ role: 'user', content: input }];
    if (Array.isArray(input)) return input.map(function (m) { return { role: m.role, content: String(m.content) }; });
    throw fail('unavailable', 'Entrada inválida');
  }

  async function call(input, opts, json) {
    opts = opts || {};
    var key = window.LISKIN_KEY.get();
    if (!key) throw fail('not_granted', 'Chave de acesso ausente');
    var images = [];
    if (opts.images && opts.images.length) images = await Promise.all(Array.prototype.map.call(opts.images, toDataUrl));
    var res;
    try {
      res = await fetch((window.LISKIN_API || '') + '/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-liskin-key': key },
        body: JSON.stringify({ messages: toMessages(input), images: images, json: !!json, search: !!opts.search }),
        signal: opts.signal
      });
    } catch (e) {
      if (e && e.name === 'AbortError') throw fail('cancelled', 'Cancelado');
      throw fail('unavailable', 'Sem conexão com o servidor');
    }
    if (res.status === 401) throw fail('not_granted', 'Chave de acesso inválida');
    if (res.status === 429) throw fail('rate_limited', 'Muitas requisições; tente de novo em instantes');
    if (!res.ok) throw fail('unavailable', 'Serviço indisponível (' + res.status + ')');
    var data;
    try { data = await res.json(); } catch (e) {
      if (e && e.name === 'AbortError') throw fail('cancelled', 'Cancelado');
      throw fail('unavailable', 'Resposta inválida');
    }
    var text = typeof data.text === 'string' ? data.text : '';
    if (typeof opts.onText === 'function') { try { opts.onText({ text: text, delta: text }); } catch (e) { /* ignora erro do callback */ } }
    return { text: text, truncated: false, sources: data.sources || [] };
  }

  function parseJsonLoose(text) {
    var t = String(text || '').trim();
    var f = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
    if (f) t = f[1].trim();
    try { return JSON.parse(t); } catch (e) { /* tenta recortar */ }
    var a = t.search(/[\[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* cai abaixo */ } }
    throw fail('unavailable', 'Resposta não é JSON válido');
  }

  function sample(input, opts) { return call(input, opts, false); }
  sample.json = async function (input, opts) {
    var r = await call(input, opts, true);
    return parseJsonLoose(r.text);
  };
  sample.limits = async function () { return { images: true }; };

  var downloads = {
    save: async function (arg) {
      var data = arg.data;
      var blob = data instanceof Blob ? data : new Blob([typeof data === 'string' ? data : JSON.stringify(data)], { type: arg.type || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = arg.filename || 'download';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return { status: 'saved' };
    }
  };

  window.claude = {
    use: async function (name) {
      if (name === 'sample') return sample;
      if (name === 'downloads') return downloads;
      return null;
    }
  };
})();
