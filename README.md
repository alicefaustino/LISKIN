# LISKIN — pacote de deploy (GitHub + Vercel)

Aplicativo pessoal de skincare, instalável no iPhone como PWA. Este pacote contém o app (um único `index.html` estático) e as funções do servidor que guardam as chaves de forma segura.

> Importante: valores como limites gratuitos, preços e nomes de modelos mudam com frequência. Onde este guia fala disso, **confira na documentação atual** de cada serviço; nada aqui é uma garantia.

## 1. O que é cada parte

| Caminho | Para que serve |
|---|---|
| `public/index.html` | O app em si (você coloca este arquivo; veja a seção 2.4). |
| `public/shim.js` | Faz o app conversar com o seu servidor quando roda fora do Claude. Guarda a chave de acesso no aparelho. |
| `public/sw.js` | Service worker: deixa o app abrir offline e recebe as notificações (push). |
| `public/manifest.webmanifest` e `public/icons/` | Nome, cores e ícones para instalar na Tela de Início. |
| `public/brand/` | Logos em SVG. |
| `api/ai.js` | Conversa com a IA (Google Gemini). A chave do Gemini fica só no servidor. |
| `api/research.js` | Pesquisa de produto na web (Gemini com busca do Google) e devolve uma ficha com as fontes. |
| `api/push-config.js` | Entrega a chave pública usada nas notificações. |
| `api/push-subscribe.js` | Guarda (ou apaga) a assinatura de notificações e os horários dos lembretes. |
| `api/push-tick.js` | Verifica quais lembretes estão na hora e envia as notificações. |
| `api/_lib.js` | Código comum (autenticação, limites, validações). Não é uma rota. |
| `test/` | Testes simples em Node (sem rede). |
| `vercel.json` | Cabeçalhos e tempo máximo das funções. |

Cores oficiais: vinho `#531B24`, bordô `#6A2931`, bege acinzentado `#C6B7A2`, nude `#E7D8C3`, creme `#F3ECE2`.

## 2. Passo a passo do deploy

### 2.1 Criar o repositório no GitHub

**Pelo site (sem terminal):**
1. Entre em github.com e faça login (crie uma conta gratuita se precisar).
2. Clique em **+** (canto superior direito) > **New repository**.
3. Nome: `liskin`. Marque **Private** (recomendado). Clique em **Create repository**.
4. Na página do repositório vazio, clique em **uploading an existing file**.
5. Arraste **o conteúdo da pasta do pacote** (as pastas `api`, `public`, `test` e os arquivos `package.json`, `vercel.json`, `.env.example`, `.gitignore`, `README.md`). Arquivos que começam com ponto podem ficar ocultos no seu computador; se não aparecerem, ative "mostrar arquivos ocultos" e inclua `.gitignore` e `.env.example`.
6. Confira que `public/index.html` está junto. Clique em **Commit changes**.

**Com git (terminal):**
```bash
cd liskin            # pasta do pacote
git init
git add .
git commit -m "LISKIN: primeira versão"
git branch -M main
git remote add origin https://github.com/SEU_USUARIO/liskin.git
git push -u origin main
```

### 2.2 Importar na Vercel
1. Entre em vercel.com e faça login com o GitHub.
2. **Add New...** > **Project** > escolha o repositório `liskin` > **Import**.
3. Em *Framework Preset* deixe **Other**. Não precisa de Build Command nem Output Directory personalizado: a Vercel serve a pasta `public/` automaticamente e `api/` como funções.
4. **Antes de clicar em Deploy**, abra **Environment Variables** e cadastre as variáveis da seção 2.3 (ou faça isso depois e use **Redeploy**).

### 2.3 Variáveis de ambiente
Em *Project > Settings > Environment Variables* (valores **nunca** vão para o GitHub):

| Variável | O que colocar |
|---|---|
| `GEMINI_API_KEY` | Chave criada no Google AI Studio (seção 3.1). |
| `GEMINI_MODEL` | Nome do modelo do Gemini. O código usa `gemini-2.5-flash` se vazio. **Confira na documentação atual** quais modelos existem e estão na camada gratuita. |
| `LISKIN_ACCESS_KEY` | Sua chave de acesso. Gere com `openssl rand -hex 24` (ou use qualquer gerador de senhas longas). Você digitará o mesmo valor no app. |
| `CRON_SECRET` | Outro segredo, gerado do mesmo jeito. Usado pelo agendador externo. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Gere com `npx web-push generate-vapid-keys` (precisa de Node instalado). Se não puder, peça a alguém que gere uma vez e guarde as duas. |
| `VAPID_SUBJECT` | `mailto:seu-email@exemplo.com` |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Do painel do Upstash (seção 3.2). |
| `TICK_WINDOW_MIN` | Opcional. Padrão 6 (para agendador a cada 5 min). |

Depois de alterar variáveis, faça **Deployments > ... > Redeploy** para valer.

### 2.4 Colocar o `index.html`
O arquivo do app deve ficar em **`public/index.html`**. No GitHub: abra a pasta `public` > **Add file** > **Upload files** > envie o `index.html` > **Commit changes**. A Vercel publica sozinha em ~1 minuto. O `index.html` deve carregar `/shim.js` antes do código do app, referenciar `/manifest.webmanifest` e registrar `/sw.js`.

### 2.5 Abrir o app
A Vercel mostra o endereço (algo como `liskin.vercel.app`). Abra e, quando o app pedir, digite a `LISKIN_ACCESS_KEY`.

## 3. Serviços externos

### 3.1 Google AI Studio (Gemini)
- Crie a chave em aistudio.google.com > **Get API key**.
- Há uma camada gratuita, mas os **limites (requisições por minuto/dia) e quais modelos a incluem mudam**. Confira a página atual de preços e limites do Gemini API.
- **Para evitar cobrança:** não ative faturamento (billing) no projeto do Google Cloud/AI Studio ligado a essa chave. Sem faturamento, ao atingir o limite a API simplesmente responde erro 429 (o app mostrará "tente de novo em instantes"). Verifique também, na documentação atual, como o uso na camada gratuita é tratado quanto a privacidade dos dados enviados.

### 3.2 Upstash Redis (guarda os lembretes)
- upstash.com > crie conta > **Create Database** (Redis), escolha uma região próxima.
- Na aba **REST API**, copie `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`.
- Existe plano gratuito; **confira os limites atuais**. O uso deste app (algumas assinaturas, um tick a cada 5 minutos) é pequeno, mas confirme. Para evitar cobrança, não cadastre cartão/plano pago.

### 3.3 cron-job.org (dispara os lembretes)
O plano Hobby da Vercel só permite tarefas agendadas uma vez por dia, por isso **o `vercel.json` não tem `crons`**. Em vez disso, um agendador externo gratuito chama `push-tick` a cada 5 minutos:
1. Crie conta em cron-job.org.
2. **Create cronjob**: URL `https://SEU-APP.vercel.app/api/push-tick`, intervalo **a cada 5 minutos**, método GET.
3. Em **Advanced > Headers**, adicione `Authorization` com o valor `Bearer SEU_CRON_SECRET`.
4. Salve e use "Test run": a resposta deve ser `{"checked":...,"sent":...}`.

O servidor envia o lembrete se o horário agendado caiu nos últimos `TICK_WINDOW_MIN` minutos e evita duplicados (uma vez por lembrete por dia).

### 3.4 Vercel Hobby
O plano gratuito (Hobby) é para **uso pessoal e não comercial**; há limites de execução, banda e duração de funções que mudam: confira em vercel.com/docs/limits e na página de preços. O `vercel.json` pede 30 s de duração máxima para as funções de IA; se o seu plano permitir menos, ajuste. O corpo de requisição das funções também tem um limite da plataforma (confira); por isso o app deve reduzir/comprimir fotos antes de enviar (o servidor aceita até ~6 MB).

### 3.5 O que pode gerar cobrança e como evitar
- Google: ativar faturamento no Google Cloud/AI Studio. **Não ative.**
- Upstash: passar do plano gratuito ou escolher plano pago. Fique no gratuito.
- Vercel: uso comercial ou acima dos limites do Hobby. Não faça upgrade sem querer; deixe a Vercel sem cartão se possível.
- Quem descobrir sua chave de acesso poderia gastar sua cota gratuita: não compartilhe a URL junto com a chave.

## 4. Instalar no iPhone
1. Abra o endereço do app no **Safari** (precisa ser o Safari).
2. Toque em **Compartilhar** (quadrado com seta) > **Adicionar à Tela de Início** > **Adicionar**.
3. **Abra o app pelo ícone** na Tela de Início (não pelo Safari).
4. Para lembretes: **iOS/iPadOS 16.4 ou superior** é exigido para Web Push. Dentro do app instalado, toque no botão de ativar lembretes; a permissão de notificação só pode ser pedida a partir de um toque, e só funciona no app instalado.

Limitações do iOS:
- Sem push no Safari comum (só no app instalado).
- Se você **negar** a permissão, ela não aparece de novo: vá em **Ajustes > Notificações > LISKIN**.
- A entrega pode atrasar alguns minutos.
- Modos de Foco / Não Perturbe silenciam as notificações.
- O iOS pode **limpar os dados do site após um período de inatividade**; use o **backup JSON** do app com regularidade.

## 5. Testar os endpoints com curl
Troque `APP`, `CHAVE` e `CRON`:
```bash
APP=https://SEU-APP.vercel.app

# público
curl $APP/api/push-config

# IA
curl -X POST $APP/api/ai -H "Content-Type: application/json" -H "x-liskin-key: CHAVE" \
  -d '{"messages":[{"role":"user","content":"Diga olá em uma frase."}]}'

# pesquisa de produto
curl -X POST $APP/api/research -H "Content-Type: application/json" -H "x-liskin-key: CHAVE" \
  -d '{"name":"Nome do produto","brand":"Marca"}'

# assinatura de push (normalmente feita pelo app; endpoint/keys vêm do navegador)
curl -X POST $APP/api/push-subscribe -H "Content-Type: application/json" -H "x-liskin-key: CHAVE" \
  -d '{"subscription":{"endpoint":"https://...","keys":{"p256dh":"...","auth":"..."}},"tz":"America/Sao_Paulo","reminders":{"am":{"on":true,"time":"08:00","days":[0,1,2,3,4,5,6],"msg":""},"pm":{"on":false,"time":"21:00","days":[],"msg":""}}}'

# remover assinatura
curl -X DELETE $APP/api/push-subscribe -H "Content-Type: application/json" -H "x-liskin-key: CHAVE" -d '{"endpoint":"https://..."}'

# tick (aceita Authorization ou x-liskin-key)
curl -H "Authorization: Bearer CRON" $APP/api/push-tick
```
Sem o header correto a resposta é `401`. Erros comuns: `500 server_not_configured` (falta variável de ambiente), `429` (limite do app ou do Gemini), `502` (erro do Gemini ou resposta vazia/bloqueada).

Formato da `ficha` do `/api/research`: textos são `string|null`; `actives`, `benefits`, `cautions` e `incompat` são `string[]|null`; `officialSourceUsed` e `found` são booleanos. `notFound` lista os campos que ficaram `null` (exceto `imageUrl`, `versionNote`, `officialSourceUsed`, `found`). Os links em `sources` vêm da busca do Google e podem ser links de redirecionamento.

Testes locais (sem rede): `npm test` (ou `node test/due.test.mjs`, `node test/api.test.mjs`, `node test/shim.test.mjs`).

## 6. Como atualizar
Edite o arquivo (no site do GitHub, ícone de lápis, ou no seu computador), faça **commit** e **push**. A Vercel publica sozinha. Como o service worker usa cache, após uma atualização o app pode abrir a versão antiga uma vez; feche e abra de novo. Se mudar arquivos do shell em `sw.js`, aumente a versão `CACHE` (por exemplo `liskin-v2`).

## 7. Segurança
- A `LISKIN_ACCESS_KEY` é um **segredo compartilhado simples**, não um login de usuários. Quem a tiver usa a sua cota. Troque-a na Vercel (e no app) se vazar.
- Nenhuma chave de API fica no front-end ou no GitHub: tudo em variáveis de ambiente. O arquivo `.env` está no `.gitignore`.
- O repositório deve ser **privado**.
- Fotos enviadas à IA vão para o Google (Gemini). Evite enviar fotos que você não queira compartilhar com o serviço; confira a política de dados da camada gratuita.
- O limite de requisições do servidor é em memória por instância (proteção básica, não absoluta).

## 8. Limitações honestas
Este pacote foi escrito sem acesso à internet, sem chaves e sem `npm install`.

**Testado** (Node, com mocks, sem rede): lógica de "lembrete devido" (`isDue`, incluindo virada de dia/ano e fuso America/Sao_Paulo), validação de entradas, autenticação, extração tolerante de JSON, normalização da ficha, cache e deduplicação do `/api/research`, fluxo do `push-tick` com Redis e web-push simulados, e o `shim.js` com `fetch` simulado. Todos os arquivos passam em `node --check`.

**NÃO testado de ponta a ponta** (exige rede, chaves e dispositivo real):
- `api/ai` e `api/research` contra o Gemini real (nome do modelo, formato exato da resposta/`groundingMetadata`, ferramenta `google_search` e limites);
- `api/push-subscribe` e `api/push-tick` com Upstash e web-push reais, e entrega real de notificações;
- o service worker, a instalação e o push em um iPhone real;
- as dependências `web-push` e `@upstash/redis` (versões em `package.json` não foram instaladas aqui; a Vercel instala no deploy);
- o comportamento exato da Vercel (limites de corpo, duração, cabeçalhos).

Se algo falhar no primeiro deploy, olhe **Vercel > Deployments > Functions/Logs**; os logs mostram só códigos de status, nunca chaves.
