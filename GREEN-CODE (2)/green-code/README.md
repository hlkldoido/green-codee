# GREEN CODE

Painel pessoal de estudos de programação: metas, calendário semanal e mensal, estatísticas, projetos avaliados por IA e a **Chara**, que cobra sua consistência (e comemora, disfarçando).

Tudo roda no seu computador. Os dados ficam num banco **SQLite** (`data/greencode.db`).

## Como rodar

Você precisa do **Node.js 22.13 ou mais novo** (https://nodejs.org). No seu computador não há nada para instalar com `npm install`: o modo local não usa dependências externas (o `@netlify/blobs` só é usado na Netlify).

```bash
cd green-code
npm start
```

Abra **http://localhost:3000**. Na primeira vez a Chara pergunta como te chamar.

Para parar: `Ctrl + C` no terminal. Seus dados continuam salvos.

## Ligar a avaliação de projetos por IA

O botão **AVALIAR MEU PROJETO** chama a API da Anthropic de verdade, passando pelo servidor. A chave **nunca** vai para o navegador.

1. Crie uma chave em https://console.anthropic.com/
2. Copie o arquivo de exemplo: `cp .env.example .env` (no Windows: `copy .env.example .env`)
3. Abra o `.env` e cole a chave em **`ANTHROPIC_API_KEY=`**
4. Reinicie o servidor (`Ctrl + C`, depois `npm start`)

Sem a chave, o site funciona normalmente. Só a avaliação avisa que a IA não está configurada. Usar a API tem custo por uso, cobrado pela Anthropic.

O arquivo `.env` está no `.gitignore`, então não vai para o GitHub por engano.

## O que tem em cada parte

| Seção | O que faz |
|---|---|
| Saudação | A Chara comenta seu dia (estudou, não estudou, sequência, metas) e mostra seu nível (LV) |
| Nossas metas | JavaScript, Python, HTML e CSS com barra, %, dias estudados, nome editável. Salva sozinho |
| Nossa semana | Segunda a domingo. Clique num dia para registrar linguagem, tempo e anotações |
| Nosso mês | Calendário completo, navegação entre meses, tons de verde por tempo estudado, resumo do mês |
| Nossos números | Dias, sequência atual e maior, horas, projetos concluídos, consistência, linguagem mais estudada, gráficos |
| Meus projetos | Cadastro com código e GitHub, status e avaliação por IA (7 critérios) |
| Fale com a Chara | Conversa por botões e texto. Ela também aparece em balões ao longo da navegação |

### Como a Chara decide o que falar

Nenhuma fala é aleatória solta. Ela lê seus registros: sequência atual, dias parados, último dia estudado, linguagens, metas e projetos. Se você não estudou, ela comenta **no dia seguinte**, logo na saudação do topo. A conversa por texto reconhece intenções simples (desculpas, desânimo, "como estou?"). **Não é uma IA**, é um conjunto de regras. Se alguém escrever algo que indique risco de se machucar, ela sai do personagem e indica o CVV (188) e o SAMU (192).

### Regras de data

- Um dia é uma data `AAAA-MM-DD` no fuso do seu computador. A virada do dia é detectada com a página aberta.
- Dia sem registro **depois** do seu primeiro registro conta como dia sem estudo. Dias **antes** do primeiro registro não contam.
- A sequência atual não quebra enquanto o dia de hoje não acabou: se hoje ainda não tem registro, ela continua a partir de ontem.
- Consistência = dias estudados ÷ dias desde o primeiro registro.

## Estrutura

```
green-code/
├── server/
│   ├── server.js     servidor local (site + API), cabeçalhos de segurança
│   ├── app.js        a API em si (rotas, login) — a mesma no PC e na Netlify
│   ├── auth.js       senha, cookie de sessão, trava contra tentativas
│   ├── jobs.js       avaliação por IA em segundo plano
│   ├── sqlite-repo.js / blob-repo.js   banco local (SQLite) e banco da Netlify (Blobs)
│   ├── netlify-handlers.js   adaptador das funções da Netlify
│   ├── db.js         SQLite: criação das tabelas
│   ├── validate.js   validação de tudo que chega do navegador
│   ├── ai.js         integração com a API de IA (chave só aqui)
│   └── config.js     lê o .env
├── public/
│   ├── index.html
│   ├── css/          tokens, base, componentes, seções, Chara
│   └── js/
│       ├── app.js, store.js, actions.js
│       ├── lib/      dates, stats, chara (falas), api, criteria   (lógica pura, testada)
│       └── ui/       uma peça por seção, janelas, avatar, gráficos
├── netlify/functions/  api.mjs e evaluate-background.mjs (modo Netlify)
├── netlify.toml      configuração da Netlify
├── tests/            testes automáticos
├── data/             banco SQLite (criado sozinho)
└── .env.example      modelo de configuração
```

## Testes

```bash
npm test
```

Cobrem datas (inclusive horário de verão), sequências, consistência, XP, as falas da Chara, toda a API com banco em memória e a integração com a IA usando um servidor de IA falso (a chave nunca aparece nas respostas nem nos arquivos do site).

## Colocar na Netlify (online, com senha)

O mesmo projeto roda na Netlify: o site fica em `public/`, a API vira uma **Netlify Function**, os dados ficam no **Netlify Blobs** (banco da própria Netlify, sem outra conta) e a avaliação por IA roda numa **função em segundo plano** (a tela mostra "Avaliando..." e atualiza sozinha).

1. Crie um repositório no GitHub e envie esta pasta (o `.gitignore` já deixa de fora `.env`, `node_modules` e o banco local).
2. Na Netlify: **Add new site → Import an existing project** → escolha o repositório. Não precisa mudar nada: o `netlify.toml` já diz a pasta publicada e as funções.
3. Em **Site configuration → Environment variables**, crie:
   - `APP_PASSWORD` — a senha do painel. Use uma frase longa; **sem ela o site não abre**.
   - `ANTHROPIC_API_KEY` — a chave da IA (só existe no servidor; o navegador nunca a recebe).
   - `ANTHROPIC_MODEL` — opcional.
4. Faça o deploy (ou **Trigger deploy** depois de criar as variáveis, pois elas só valem em deploys novos).
5. Abra o endereço `https://seu-site.netlify.app`, digite a senha e use normalmente.

Cuidados:

- **Seus dados na Netlify são outros** que os do computador: o `data/greencode.db` local não sobe. O que você registrar online fica no Blobs.
- O Blobs é compartilhado entre os deploys do site, inclusive **Deploy Previews**. Quem abrir um preview ainda precisa da senha, mas prefira desligar previews públicos.
- Não consegui confirmar na documentação se o Blobs está liberado no plano gratuito: se o primeiro acesso mostrar erro de armazenamento, confira o plano da Netlify.
- Se a avaliação demorar, a tela espera até 12 minutos; depois disso mostra erro e você pode tentar de novo.
- Para trocar a senha, mude `APP_PASSWORD` e faça um novo deploy.

## Backup e dados

Copie o arquivo `data/greencode.db` para guardar tudo (registros, metas, projetos, avaliações). Para recomeçar do zero, pare o servidor e apague esse arquivo.

## Segurança

- O servidor escuta só em `127.0.0.1` (apenas o seu computador) e recusa pedidos com `Host` estranho.
- Escritas exigem `Content-Type: application/json`, o que impede outros sites de enviarem formulários para o seu servidor local.
- O navegador nunca recebe a chave de IA. Todo texto vindo do banco é escapado antes de aparecer na tela.
- No computador, o login é opcional (só você acessa). Se colocar `HOST=0.0.0.0`, defina também `APP_PASSWORD` no `.env`, senão qualquer pessoa na sua rede acessa seus dados.
- Na Netlify o login é **obrigatório**: se `APP_PASSWORD` não estiver configurada, o site fica fechado (erro 503), nunca aberto.
- A senha vira um cookie `HttpOnly` + `SameSite=Strict` (+ `Secure` no https). Depois de 8 erros seguidos o login trava por 15 minutos.

## A imagem da Chara

A imagem fica em `public/assets/chara.png` (PNG com fundo transparente). Para trocar a arte, basta substituir esse arquivo, sem mexer no código.

- **Mascote flutuante:** a Chara fica sempre na tela. **Arraste** com o mouse ou o dedo; ela lembra onde você a deixou (neste navegador). Com ela focada, as **setas do teclado** também a movem (Shift = passo maior). Um clique simples abre a conversa.
- **Humor:** o desenho é um só, mas o humor muda o movimento: pula quando está feliz, treme quando está irritada, murcha quando está decepcionada, inclina a cabeça quando está convencida.
- **Referências a Undertale:** caixas de diálogo com `*`, coração pixelado e "LV" no lugar de "nível".
