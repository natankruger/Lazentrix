# Lazentrix

Aplicativo desktop para preparar trabalhos raster e vetoriais, gerar e simular G-code e controlar gravadoras a laser compatíveis com GRBL. Construído com Tauri, Rust, Vue 3, TypeScript, Pinia e Fabric.js.

## Recursos

### Projetos e área de trabalho

- Criar, abrir e salvar projetos. Os novos projetos usam o formato `.lazentrix`; projetos `.lasercnc` existentes e arquivos JSON compatíveis continuam podendo ser abertos.
- Na tela inicial, importe artes, abra um projeto ou escolha uma mesa em branco. Arraste várias artes juntas ou um único projeto. Use **Novo** para voltar à tela inicial.
- **Projetos recentes** guarda até três cópias locais no IndexedDB desta instalação ou navegador. Para carregar mudanças feitas fora do Lazentrix, use **Abrir projeto**. Remover uma cópia dos recentes preserva o arquivo original.
- Migrar automaticamente projetos V1/V2 para V3, que salva todas as mesas no mesmo arquivo.
- Desfazer e refazer alterações por mesa durante a sessão (até 50 estados).
- Configurar a mesa de trabalho em milímetros, com largura, altura e origem inferior esquerda, central ou inferior direita.
- Ver régua, grade e dimensões da mesa; aplicar zoom, enquadrar e deslocar a visualização.
- Use **Importar arte** (`Ctrl+I`) para escolher um ou mais arquivos ou arraste-os sobre a mesa. A borda laranja indica onde soltar. PNG, JPG e SVG são ajustados ao material. LAC mantém suas medidas originais.
- O painel **Objetos** mostra a quantidade de objetos na mesa ativa. Agrupar mantém essa contagem. As ações do painel aparecem quando há objetos na mesa.

### Mesas em abas

- As abas ficam acima do desenho, abaixo dos controles de posição. A aba selecionada é a mesa aberta.
- Use `＋` para criar uma mesa, arraste para reordenar e use `×` para excluir com confirmação. A última mesa e a mesa em execução não podem ser excluídas.
- Clique direito na aba ou `Shift+F10` abre as opções de configurar, renomear, duplicar, reordenar e excluir. Setas, Home e End navegam pelas abas.
- “Configurar mesa…” abre material, formato A4/personalizado, dimensões e posição X/Y. Salvar aplica uma única alteração; cancelar conserva os valores anteriores. O contorno do material não desloca os desenhos.
- Cada mesa conserva seus objetos, camadas, histórico, seleção, zoom e G-code. A máquina é compartilhada.
- “Copiar para mesa…” pode ser desfeito no destino. “Mover para mesa…” exige confirmação e reinicia os históricos das duas mesas. Excluir mesas não pode ser desfeito.
- LAC com mesas de fabricação cria abas com suas transformações; múltiplos canvases também são separados. Artes não distribuídas ficam em uma aba própria. Uma mesa LAC simples continua entrando na aba atual.
- Durante um trabalho, outras mesas podem ser editadas, validadas e pré-visualizadas. A barra inferior identifica a mesa em execução e a mesa em edição. O trabalho em andamento e as configurações da máquina permanecem bloqueados até o encerramento.
- A barra aparece no homing do trabalho ou do frame. Durante a execução, **Pausar** ou **Retomar**, **Cancelar trabalho** e **Parar agora** ficam acessíveis mesmo com a prévia ou os diálogos do aplicativo abertos. O percentual indica o envio do G-code. Em **Finalizando**, a aplicação aguarda a confirmação de término do GRBL.
- Projetos não salvam históricos, imagens processadas, G-code ou execução. Não há fila automática nem exportação LAC.

### Importação de arte

- Importar imagens raster comuns, SVG e arquivos de projeto `.lac`.
- Separar artes importadas em objetos editáveis e sugerir camadas conforme o conteúdo e as cores.
- Preservar grupos e cores ao importar vetores SVG.
- Reconstruir de arquivos `.lac` curvas, grupos, preenchimentos com vazios e dimensões/posições originais, com avisos quando algum recurso não puder ser mantido.
- Converter imagens raster para PNG seguro durante a importação e limitar arquivos de entrada a 100 MB.

### Edição e organização

- Selecionar um ou vários objetos, duplicar, excluir, agrupar, desagrupar e atribuir objetos a camadas.
- Mostrar/ocultar e bloquear objetos; navegar pela hierarquia de grupos.
- Mover e redimensionar na mesa ou informar posição X/Y, largura, altura e rotação numericamente.
- Manter proporção, escolher âncora de transformação, espelhar horizontal ou verticalmente e alinhar/distribuir objetos.
- Ativar encaixe (snap) na grade, na mesa e em outros objetos.
- Alternar o tema claro/escuro da mesa.

### Preparação de imagens e vetores

- Ajustar brilho, contraste e gamma e recortar imagens sem destruir o original.
- Processar imagens em escala de cinza, dithering ou hachura cruzada; dithering Floyd–Steinberg, Atkinson, Stucki e Jarvis.
- Vetorizar uma imagem para corte com limiar, inversão, remoção de manchas, suavização, simplificação e nível de detalhe configuráveis, com prévia antes de aplicar; manter e alternar a imagem original como referência.
- Criar um corte destacado como contorno externo, círculo ou quadrado, configurando espaçamento, sensibilidade e suavização.
- Converter vetores em percursos de linha ou preenchimento por hachura; preservar contornos internos e ordenar contornos internos antes dos externos.

### Camadas, materiais e gravação

- Usar camadas de imagem, linha e preenchimento; mudar ordem, cor, visibilidade e ativar/desativar a saída por camada.
- Configurar velocidade, potência em porcentagem, potência mínima/máxima no modo dinâmico, passadas, DPI, densidade/intervalo e direção de varredura.
- Escolher varredura horizontal, vertical ou cruzada; as passadas raster podem alternar o sentido do movimento.
- Selecionar disparo constante (M3) ou dinâmico (M4) conforme a operação.
- Salvar, editar, aplicar e excluir predefinições locais de material por tipo de operação; copiar/colar ajustes entre camadas.
- Aplicar um material copia seus parâmetros. Editar o cadastro não atualiza camadas existentes; reaplique explicitamente quando desejar.
- Converter a potência percentual para o valor S máximo configurado ou informado pela controladora (`$30`).

### G-code e pré-visualização

- Gerar G-code de raster, contorno vetorial e preenchimento hachurado em várias camadas e passadas.
- Validar se os objetos de saída cabem no material e na máquina, e se o percurso cabe na mesa e calcular linhas, movimentos, dimensões e tempo estimado.
- Inspecionar o percurso em uma prévia 2D com zoom, enquadramento, movimentos de deslocamento opcionais e simulação pausável.
- Ajustar a velocidade da simulação entre 1× e 20×, avançar pelo percurso e acompanhar coordenadas, potência e progresso.
- Gerar um frame de conferência ao redor da arte com o laser desligado.
- Gerar movimentos em milímetros e coordenadas absolutas, desligando o laser entre camadas e ao final do trabalho.

### Controle da máquina

- Detectar portas seriais e conectar a controladoras GRBL, configurando porta e baud rate.
- Consultar identificação e parâmetros da controladora e sugerir dimensões e potência máxima quando diferirem da configuração local.
- Configurar dimensões, origem, velocidade de deslocamento e valor S máximo da máquina.
- Referenciar a mesa por homing antes do frame e da execução do trabalho. Em **Máquina → Movimento**, escolha o passo de 0,1, 1 ou 10 mm (padrão) antes de usar os direcionais. O botão central faz o homing.
- Transmitir G-code linha a linha, aguardando respostas da controladora e mostrando progresso.
- **Cancelar trabalho** e **Parar agora** enviam a mesma sequência de parada por software ao GRBL (`!` e `Ctrl-X`). O desbloqueio da controladora (`$X`) fica no terminal.
- Usar o console para acompanhar mensagens enviadas/recebidas, ver/copiar G-code, limpar o histórico e enviar comandos manuais.

## Requisitos

- Node.js 20 ou mais recente.
- Rust e os [pré-requisitos do Tauri 1 para Windows](https://v1.tauri.app/v1/guides/getting-started/prerequisites/).
- Controladora compatível com GRBL 1.1 recomendada; a controladora precisa ter homing ativado para os fluxos de frame e execução automática.

## Desenvolvimento

```bash
npm install
npm run tauri dev
```

No Windows, gere o executável com `npm run build:exe`. O comando compila a versão de lançamento e confere as duas cópias na raiz do projeto, `Lazentrix.exe` e `Lazentrix-v<versão>.exe`. Antes de uma nova versão, mantenha o número sincronizado em `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e nos respectivos arquivos de lock.

Para gerar o instalador, use o comando abaixo.

```bash
npm run tauri build
```

## Fluxo de uso

### Biblioteca de materiais

Abra **Materiais** na tela inicial para gerenciar a biblioteca sem alterar o projeto. No editor, use **Camada → Perfil de gravação → Gerenciar** para também comparar e aplicar perfis à camada ativa. O campo **Material da mesa** identifica a peça física e não aplica parâmetros de gravação.

- Busque por nome, descrição ou espessura e filtre por operação ou favoritos. A estrela coloca o perfil no início da lista e da seleção rápida.
- Use **Novo perfil** para cadastrar imagem, linha ou preenchimento. **Duplicar** cria um perfil independente, com outro ID e sem a estrela do original.
- Use **Comparar com** para destacar diferenças entre perfis ou em relação à camada atual. Só é possível aplicar perfis da mesma operação. O disparo, a velocidade, as potências e as passadas são copiados. A densidade, o DPI e a direção permanecem na camada.
- Editar ou excluir um perfil preserva os valores dos trabalhos. Use **Reaplicar à camada** para atualizar a camada selecionada. **Personalizado** indica ajustes sem vínculo ativo com um perfil.

No Windows, o aplicativo Tauri instalado e o Tauri em desenvolvimento compartilham `%LOCALAPPDATA%\com.lazentrix.desktop\material-presets.json`. Abrir projetos, trocar mesas e atualizar o aplicativo não substitui essa biblioteca. O navegador comum usa uma biblioteca separada na chave local `lazentrix.material-presets`.

O campo opcional `favorite` é compatível com a versão 1. Perfis antigos sem esse campo são lidos como não favoritos, sem reescrita na abertura. Perfis sem `laserMode` preservam o disparo da camada ao aplicar, inclusive após edição ou duplicação, até que seja escolhido um modo explícito.

O formato publicado é `{ schemaVersion: 1, revision, presets, migratedSources }`. Na inicialização, os materiais das chaves `lazentrix.preferences.v2` e `lasercnc.preferences.v2` são migrados independentemente, uma vez por origem/chave. IDs existentes têm prioridade; nomes iguais com IDs diferentes permanecem separados. As fontes antigas são preservadas, sem reimportar materiais excluídos. Campos desconhecidos e perfis antigos sem `laserMode` continuam compatíveis.

Salvar e excluir aguardam a gravação definitiva. O arquivo é escrito por substituição atômica, com sincronização, bloqueio entre processos em `material-presets.lock` e conferência da revisão. Uma alteração em outra instância recarrega a lista e exige revisar o formulário antes de salvar novamente.

`material-presets.json.bak` guarda a última biblioteca válida. Se o principal estiver corrompido, um backup válido é restaurado e o arquivo problemático é preservado em `material-presets.corrupt-*.json`, com aviso na interface. Sem backup válido, ou com schema mais novo que o suportado, alterações são bloqueadas e os dados permanecem intactos. Não apague esses arquivos para resolver um erro de leitura.

Para recuperação de dados antigos do WebView, faça uma cópia datada dos registros extraídos antes de importar os perfis; nunca edite o LevelDB original. A identidade `com.lazentrix.desktop` participa dos diretórios persistentes e só pode mudar com migração explícita. A regra permanente e os requisitos de regressão estão em [AGENTS.md](AGENTS.md).

### Preparar um trabalho

1. Crie/abra um projeto ou importe uma ou mais artes para a mesa.
2. Configure as dimensões da máquina e ajuste os objetos e as camadas.
3. Selecione o material ou defina velocidade, potência, densidade e passadas.
4. Use **Validar** ou **Pré-visualizar** para compilar e revisar o percurso.
5. Conecte à controladora, confira os parâmetros detectados e execute o **Frame** para confirmar a área.
6. Inicie o trabalho. O Lazentrix fará homing e referenciará a mesa antes da operação.

Os parâmetros de máquina, camadas, predefinições de materiais e tema da mesa são guardados localmente. O arquivo de projeto guarda a máquina, as camadas e os objetos do trabalho.

## Limitações

- A importação `.lac` foi validada com Bambu Suite 1.2.2 e 1.3. Caminhos M/L/C/Z, grupos, preenchimentos com vazios e imagens são preservados quando suportados; apenas o primeiro canvas é importado. Recursos não suportados geram avisos. Reimporte o `.lac` original para corrigir projetos que já tenham salvado vetores deformados.
- Não há importação de DXF, PDF, AI ou PLT, ferramenta de texto, edição de nós Bézier nem operações booleanas.
- Inclinação em transformações raster provenientes de `.lac` é aproximada por escala e rotação.
- A compatibilidade serial e os parâmetros de velocidade/potência devem ser confirmados na controladora e na máquina reais.

## Segurança

A parada de software depende do computador, da conexão USB, do firmware e da alimentação; ela **não substitui uma parada de emergência física** que corte a energia do laser. Use exaustão adequada, proteção ocular compatível, nunca deixe a máquina sem supervisão e teste potência e velocidade em retalhos do material.

## Estrutura principal

- `src/components/CanvasEditor.vue`: mesa, seleção, transformações, histórico e projetos.
- `src/components/InspectorPanel.vue`: propriedades, camadas, materiais e configuração da máquina.
- `src/utils/artworkImporter.ts` e `src/utils/lacImporter.ts`: importação de arte e reconstrução segura de arquivos `.lac`.
- `src/utils/vectorizer.ts` e `src/utils/cutOutline.ts`: vetorização e criação de cortes destacados.
- `src/utils/gcodeGenerator.ts`: geração, frame, validação e estatísticas do G-code.
- `src/components/GCodePreview.vue`: simulação 2D do percurso.
- `src/composables/useSerial.ts` e `src-tauri/src/serial.rs`: conexão serial, protocolo e transmissão GRBL.
- `src-tauri/src/main.rs`: comandos Tauri para streaming, jog, homing e parada por software.

## Licença

MIT
