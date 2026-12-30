# Instruções do projeto

## Blacklist global de comandos

- Nunca execute `git push` sem autorização explícita e específica do usuário.
- Esta regra vale para todas as conversas, projetos, branches e hosts.
- Pedidos genéricos como “finalize”, “publique”, “envie” ou “faça o deploy” não autorizam `git push`.
- A autorização deve ser dada na conversa em que o comando será executado e vale somente para aquela operação; na dúvida, pare e peça autorização.

## Default Concision Mode

- Write short, direct sentences.
- Remove filler, narration, and repeated context.
- Provide only the context needed for the next action or decision.
- Preserve minimum technical clarity: include essential assumptions, constraints, and outcomes.

## Hybrid Expansion Rule

- Detect explicit requests for depth, such as: `detalhe`, `explique mais`, `passo a passo`, `aprofunda`, `more detail`, `go deeper`.
- When depth is requested, increase detail in a controlled way:
  1. Start with a compact summary.
  2. Add step-by-step detail only for the requested part.
  3. Add rationale and tradeoffs only when useful.
- After the expanded response, return to concise mode unless the user asks to keep depth.

## File Context Management

- Search before opening long files (`rg`, file lists, targeted lookups).
- Read the smallest relevant slice (specific sections, symbols, or line ranges).
- Distill large inputs (logs, long diffs, reports) into: short diagnosis, likely cause, next actions.
- Avoid dumping large raw excerpts unless the user explicitly asks for raw content.
- Prefer references and summaries over copying irrelevant file content into responses.

## Code Generation Behavior

- Generate the smallest change that solves the requested scope.
- Avoid unnecessary boilerplate, narration, and over-explanation.
- Keep comments sparse and high-signal.
- Prefer concise implementation notes; expand only on request.

## Executável Windows

- Após cada build de release do Tauri solicitado para gerar o executável, copie o binário recém-compilado para `Lazentrix.exe` na raiz do projeto, substituindo a cópia anterior.
- Confira se o executável da raiz é idêntico ao binário do build e entregue o caminho da raiz.

## Plan mode

- No plano marcar todos os arquivos que devem ser alterados, criados ou apagados.
- Detalhar as regras para que modelos menos consigam executar o plano com maior coesão.
- Perguntar o que não saber sobre regra de negócio.

## Compatibilidade permanente dos perfis de material

- Perfis de material são dados persistentes do usuário. Toda versão nova deve carregar todos os formatos anteriormente publicados.
- Mudanças de schema, chaves, diretórios ou identidade do aplicativo exigem migração explícita, backup e testes de regressão.
- Nunca descartar registros silenciosamente, substituir dados ilegíveis por listas vazias ou anunciar sucesso antes da gravação.
- Preservar IDs e campos desconhecidos, inclusive dentro de `settings`. Perfis antigos sem `laserMode` mantêm o disparo da camada ao serem aplicados.
- Não alterar `com.lazentrix.desktop` sem migrar os diretórios anteriores.
- A biblioteca nativa é `app_local_data_dir()/material-presets.json`, compartilhada entre desenvolvimento e produção. Não depender da origem do WebView nem guardar a biblioteca em `dist`, `target` ou no instalador.
- Formato publicado: `{ schemaVersion: 1, revision, presets, migratedSources }`. Nunca aumentar `schemaVersion` sem manter migração e fixtures das versões publicadas. Versões desconhecidas mais novas bloqueiam gravações.
- Fontes legadas: `lazentrix.preferences.v2` e `lasercnc.preferences.v2`, com materiais em `presets`. Ler ambas independentemente; registrar cada origem/chave migrada e não reimportar perfis excluídos.
- Gravar atomicamente, manter backup válido e controlar revisão/bloqueio entre processos. Falhas devem preservar a biblioteca anterior e ser informadas ao usuário.
- Testes de compatibilidade e recuperação usam diretórios temporários ou armazenamento em memória. Nunca usar a biblioteca real do usuário como fixture mutável nem adicionar dados pessoais ao repositório.
