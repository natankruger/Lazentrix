# Lazentrix

O Lazentrix é um aplicativo de **corte e gravação a laser para Windows**. Ele transforma imagens e vetores em G-code, simula o percurso e controla gravadoras com **GRBL** pela porta serial.

No exemplo abaixo, uma camada grava a paisagem e outra recorta o contorno. Você define velocidade, potência e número de passadas para cada operação.

[Primeiros passos](#primeiros-passos) · [Aplicativo para Windows](#aplicativo-para-windows) · [Conectar a gravadora](#conectar-a-gravadora) · [Formatos](#recursos-e-formatos) · [Contribuir](#contribuir)

![Editor do Lazentrix com a ilustração de um lobo na mesa e as camadas de corte e gravação à direita](docs/images/editor.png)

## Primeiros passos

Você pode testar o editor no navegador **sem conectar uma gravadora**. Para controlar a máquina, use o [aplicativo para Windows](#aplicativo-para-windows).

Clone o repositório com Git e instale as dependências com npm. O exemplo foi testado com Node.js 24.

```sh
git clone https://github.com/natankruger/Lazentrix.git
cd Lazentrix
npm ci
```

### Testar no navegador

```sh
npm run dev
```

Abra [localhost:5173](http://localhost:5173). Em **Importar arte** (`Ctrl+I`), escolha um PNG, JPG ou SVG. Confira as operações em **Camada** e clique em **Pré-visualizar → Simular** para ver o percurso, o tempo estimado e a potência em cada ponto.

<details>
<summary><strong>Como simular o exemplo do lobo</strong> com o arquivo do repositório</summary>

O arquivo [lac-example.lac](lac-example.lac) contém a arte *Arrowhead Wolf Scenic Cut and Engrave*. Ela é maior que a área padrão de **200 × 200 mm**, por isso aparece um aviso ao importar. Para simular com a origem no canto inferior esquerdo, ajuste o material e a arte.

1. Use **Importar arte** e escolha `lac-example.lac` na raiz do projeto. O desenho fica em **Mesa 1**. A aba **Não distribuídos** guarda um contorno extra.
2. Clique com o botão direito em **Mesa 1** e escolha **Configurar mesa**. Defina a largura e a altura do material como **200 mm** e clique em **Salvar**.
3. Em **Objetos**, selecione o grupo inteiro. Na barra superior, escolha o ponto central da grade de âncoras e mantenha a proporção travada.
4. Defina a largura **L** como **190 mm**. Em seguida, ajuste **X** e **Y** para **100 mm** cada.
5. Abra **Pré-visualizar** e clique em **Simular**. Arraste a barra inferior para inspecionar um trecho ou mude a velocidade de 1× a 20×.

![Simulação do G-code em 64% do percurso, com a posição do laser e a potência calculada](docs/images/simulacao.png)

Os valores das capturas servem apenas para a simulação. Escolha os parâmetros de gravação conforme sua máquina e o material.

</details>

### Aplicativo para Windows

Para compilar o aplicativo, instale o Rust 1.88 ou superior, o Visual Studio Build Tools com C++, o Windows SDK e o WebView2. Consulte o [guia do Tauri 1 para Windows](https://v1.tauri.app/v1/guides/getting-started/prerequisites/).

Depois dos [primeiros passos](#primeiros-passos), escolha um comando na pasta `Lazentrix`. Antes de usar `npm run tauri dev`, encerre qualquer `npm run dev` deste projeto com `Ctrl+C` para liberar a porta 5173.

| Objetivo | Comando |
| --- | --- |
| Abrir o aplicativo em desenvolvimento | `npm run tauri dev` |
| Gerar o executável | `npm run build:exe` |
| Gerar o instalador | `npm run tauri build` |

Após `npm run build:exe`, abra **`Lazentrix.exe`** na raiz do projeto. O comando também gera `Lazentrix-v<versão>.exe` e verifica se as duas cópias são idênticas ao binário compilado.

## Conectar a gravadora

> [!WARNING]
> **Nunca deixe a gravadora sem supervisão.** Use materiais compatíveis, exaustão adequada e proteção ocular indicada para o seu laser. **Cancelar trabalho** e **Parar agora** dependem da conexão e não substituem uma parada de emergência física. Siga o manual da máquina e as [orientações de segurança para corte a laser](https://www.colorado.edu/ehs/laboratory-research-safety/laser-safety/laser-cutters).

Recomendamos uma controladora compatível com **GRBL 1.1**. **Frame** e **Iniciar** fazem o referenciamento automático dos eixos (*homing*). Esse movimento requer uma máquina preparada para *homing* e o recurso habilitado na controladora (`$22=1`).

1. No aplicativo, abra **Máquina**, escolha a porta serial e a taxa de comunicação da controladora e clique em **Conectar**.
2. Confira a origem. Se as dimensões (`$130` e `$131`) ou o S máximo (`$30`) divergirem entre o projeto e a controladora, a execução fica bloqueada. Revise os valores antes de escolher **Usar valores do GRBL**.
3. Revise a ordem das camadas com saída ativa e ajuste velocidade, potência e passadas. O disparo dinâmico `M4` requer o [modo laser do GRBL 1.1](https://github.com/gnea/grbl/wiki/Grbl-v1.1-Laser-Mode) ativo (`$32=1`).
4. Clique em **Validar** ou **Pré-visualizar**. Com a área de movimento livre, use **Frame** para conferir o contorno do trabalho com o laser desligado.
5. Teste os parâmetros em um retalho do mesmo material. Depois, posicione a peça, confira a área novamente e clique em **Iniciar**.

A barra inferior mostra quanto do G-code foi **enviado**. Em **Finalizando**, aguarde a confirmação de término do GRBL antes de retirar a peça.

<details>
<summary>Movimento manual, terminal e controles de execução</summary>

- Em **Máquina → Movimento**, escolha o passo de 0,1, 1 ou 10 mm antes de usar os direcionais. O botão central inicia o *homing*.
- O **Terminal GRBL** mostra comandos e respostas. Nele você pode copiar o G-code, enviar comandos manuais e acessar o desbloqueio da controladora.
- **Pausar** e **Retomar** controlam o trabalho em andamento. **Cancelar trabalho** e **Parar agora** enviam a mesma sequência de parada por software (`!` e `Ctrl+X`).

</details>

## Recursos e formatos

| Entrada | O que o Lazentrix faz |
| --- | --- |
| PNG e JPG | Ajusta a imagem ao material. Permite recortar, ajustar brilho e contraste, aplicar tons de cinza, *dithering* ou hachura cruzada e criar um contorno de corte. |
| SVG | Importa vetores, grupos e cores. Use **Linha** para percorrer contornos e **Preenchimento** para gravar áreas internas com hachuras. |
| `.lac` do Bambu Suite | Preserva as medidas originais e separa mesas de fabricação e áreas de desenho em abas. Ignora os comandos e as configurações da máquina de origem. |
| `.lazentrix`, `.lasercnc` e JSON compatível | Use **Abrir projeto**. O editor lê projetos antigos e salva todas as mesas em um único arquivo `.lazentrix`. |

O limite é de **100 MB por arquivo de arte**. O editor não importa DXF, PDF, AI ou PLT e não exporta `.lac`. Use um editor vetorial para converter textos em curvas, editar nós Bézier ou fazer operações booleanas antes de importar o SVG.

<details>
<summary>Organizar mesas, objetos e camadas</summary>

- **Mesas.** Use `+` para criar uma aba, arraste para reordenar e abra o menu com o botão direito ou `Shift+F10`. Em **Configurar mesa**, escolha o formato A4 ou personalizado e ajuste a posição do material sem deslocar o desenho.
- **Objetos.** Agrupe, alinhe, distribua e espelhe objetos. Use a barra superior para definir posição, tamanho e rotação. A roda do mouse controla o zoom. Arraste com o botão do meio para mover a vista.
- **Histórico.** Cada mesa mantém até 50 estados por sessão. **Copiar para mesa** pode ser desfeito no destino. **Mover para mesa** reinicia os históricos das duas mesas. Excluir uma mesa é irreversível.
- **Imagens.** A vetorização mostra uma prévia e permite manter o original como referência. Para um corte destacado, escolha contorno externo, círculo ou quadrado e ajuste o espaçamento.
- **Camadas.** Escolha imagem, linha ou preenchimento, disparo constante (`M3`) ou dinâmico (`M4`) e os parâmetros de cada operação. Use **Copiar** e **Colar** para reutilizar ajustes.
- **Execução.** A máquina e a mesa em execução ficam bloqueadas. Você pode editar e simular as outras mesas. Cada trabalho precisa ser iniciado separadamente.

</details>

<details>
<summary>Compatibilidade com o Bambu Suite</summary>

A importação foi testada com arquivos das versões 1.2.2 e 1.3. Um `.lac` simples entra na mesa ativa. Arquivos com várias áreas de desenho ou mesas de fabricação geram abas separadas. Objetos sem mesa atribuída vão para **Não distribuídos**.

Confira os avisos de importação. O Lazentrix reconstrói caminhos M/L/C/Z, grupos, imagens e preenchimentos com vazios. A inclinação de imagens pode ser aproximada por escala e rotação. Se um projeto antigo contém vetores deformados, reimporte o `.lac` original.

</details>

## Projetos e perfis de material

O arquivo `.lazentrix` guarda a configuração da máquina, as mesas, as camadas e os objetos. O histórico, as imagens processadas, o G-code e o andamento da execução ficam fora do arquivo.

A lista **Projetos recentes** mantém até três cópias locais. Se editou o arquivo em outro lugar, use **Abrir projeto** para carregar a versão atual. Remover um item da lista preserva o original.

**Material da mesa** identifica a peça. Para configurar a gravação, escolha um perfil da mesma operação em **Camada → Perfil de gravação**. Use **Gerenciar** para comparar ajustes ou **Materiais** na tela inicial para organizar a biblioteca.

Ao aplicar um perfil, a camada recebe uma cópia do modo de disparo, da velocidade, das potências e das passadas. DPI, densidade e direção permanecem na camada. Editar ou excluir o perfil preserva os trabalhos existentes. Use **Reaplicar à camada** para adotar novos valores.

<details>
<summary>Onde ficam os perfis e como recuperar a biblioteca</summary>

No Windows, o aplicativo instalado e o Tauri em desenvolvimento compartilham o arquivo `%LOCALAPPDATA%\com.lazentrix.desktop\material-presets.json`. O navegador mantém uma biblioteca separada na chave `lazentrix.material-presets`.

O arquivo `material-presets.json.bak` guarda a última biblioteca válida. Se o arquivo principal estiver corrompido, o aplicativo restaura o backup válido, preserva o original em `material-presets.corrupt-*.json` e exibe um aviso. Sem backup válido ou diante de um formato mais novo, a gravação fica bloqueada. **Preserve esses arquivos** para a recuperação.

A gravação é atômica, com bloqueio entre processos e controle de revisão. Se outra instância alterar a biblioteca, revise os dados recarregados antes de salvar novamente.

</details>

## Contribuir

A interface usa Vue 3, TypeScript, Pinia e Fabric.js. O aplicativo desktop usa Tauri 1 e Rust.

<details>
<summary>Onde encontrar cada recurso no código</summary>

| Área | Onde começar |
| --- | --- |
| Editor e mesas | [CanvasEditor.vue](src/components/CanvasEditor.vue) e [appStore.ts](src/stores/appStore.ts) |
| Importação | [artworkImporter.ts](src/utils/artworkImporter.ts) e [lacImporter.ts](src/utils/lacImporter.ts) |
| G-code e simulação | [jobCompiler.ts](src/utils/jobCompiler.ts), [gcodeGenerator.ts](src/utils/gcodeGenerator.ts) e [GCodePreview.vue](src/components/GCodePreview.vue) |
| Comunicação GRBL | [useSerial.ts](src/composables/useSerial.ts) e [serial.rs](src-tauri/src/serial.rs) |
| Perfis de material | [materialLibrary.ts](src/utils/materialLibrary.ts) e [material_library.rs](src-tauri/src/material_library.rs) |

</details>

Ao abrir um [pull request](https://github.com/natankruger/Lazentrix/pulls), explique a mudança e como testá-la. Inclua um exemplo que reproduza o problema ou uma captura de tela se a mudança for visual.

Execute as verificações aplicáveis na raiz do projeto.

```sh
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

<details>
<summary>Compatibilidade de dados e versões</summary>

- O formato de projeto V3 reúne todas as mesas. Mantenha a leitura de projetos V1 e V2.
- A biblioteca usa `{ schemaVersion: 1, revision, presets, migratedSources }`. Preserve IDs, campos desconhecidos e perfis sem `favorite` ou `laserMode`. Na ausência de `laserMode`, a camada conserva o disparo atual.
- As fontes `lazentrix.preferences.v2` e `lasercnc.preferences.v2` são migradas uma vez por origem e chave. Preserve os dados originais e evite reimportar perfis excluídos.
- Use diretórios temporários ou armazenamento em memória nos testes. Consulte as [regras de compatibilidade](AGENTS.md) antes de alterar a persistência ou a identidade do aplicativo.
- Ao preparar uma versão, sincronize `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` e os respectivos arquivos de lock.

</details>

## Licença

O código do Lazentrix usa a [licença MIT](https://opensource.org/license/mit). Veja também os [créditos do arquivo de teste Pokémon Set 1](src/utils/__fixtures__/README.md).
