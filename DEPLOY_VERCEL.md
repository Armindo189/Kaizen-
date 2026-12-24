# Publicação na Vercel — KAIZÉN DERIV PRO BOT

O projeto está preparado para publicar na Vercel sem alterações adicionais no código.

## 1. Configurado automaticamente no repositório
- `vercel.json`: build (`npm run build` → `dist/`), funções serverless (`api/index.ts`), cabeçalhos de segurança, cache otimizado e fallback SPA.
- `api/index.ts`: expõe toda a API Express (`/api/*`) como função serverless compatível com a Vercel.
- `server.ts` / `server/db.ts`: deteta automaticamente `VERCEL=1`, não chama `app.listen()`, não deixa timers ativos e copia a base SQLite saudável para `/tmp/deriv_pro.sqlite` (gravável na Vercel).
- `package.json`: `"engines": { "node": "22.x" }` (necessário para `node:sqlite`).
- `.vercelignore`: exclui backups (`.backup_*`), ficheiros temporários e segredos locais.
- `supabase/schema.sql`: atualizado com todas as **36 tabelas** e RLS ativado.
- `firestore.rules`: regras de segurança do Firebase Firestore já publicadas na base `ai-studio-derivprobot-ccde7c33-5028-4a83-bb1d-b91e7079def4`.

## 2. Variáveis de ambiente obrigatórias na Vercel
Adicione em **Project Settings → Environment Variables**:
- `GEMINI_API_KEY`
- `GROQ_API_KEY` (opcional, Multi-AI)
- `OPENROUTER_API_KEY` (opcional, Multi-AI)
- `HUGGINGFACE_API_KEY` (opcional, Multi-AI)
- `ADMIN_ACCESS_CODE`
- `SESSION_SECRET` (string aleatória forte, 32+ caracteres)
- `TOKEN_ENCRYPTION_KEY` (string aleatória forte, 32+ caracteres)
- `APP_URL` (ex.: `https://seu-projeto.vercel.app`)
- `FIREBASE_PROJECT_ID` (`gen-lang-client-0222109692`)
- `FIRESTORE_DATABASE_ID` (`ai-studio-derivprobot-ccde7c33-5028-4a83-bb1d-b91e7079def4`)

## 3. Passo final no Firebase Console
Após a Vercel gerar o domínio público (`.vercel.app` ou domínio próprio):
1. Abra **Firebase Console → Authentication → Settings → Authorized domains**.
2. Adicione o domínio da Vercel para o login Google funcionar em produção.

## 4. Nota importante sobre base de dados SQLite na Vercel
- A Vercel é serverless: o **Firebase Firestore** persiste na nuvem de forma permanente entre deploys.
- O ficheiro SQLite em `/tmp/deriv_pro.sqlite` funciona para API e testes, mas **pode ser reiniciado em cold starts**. Para persistência total das 36 tabelas SQL em produção contínua, importe `supabase/schema.sql` num Postgres gerido (Supabase/Neon) ou hospede o backend Node numa VPS/Cloud Run com disco persistente.
