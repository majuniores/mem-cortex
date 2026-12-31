# mem-cortex

**Existe um Cortex aqui?** Dê ao próximo agente um lugar confiável para consultar antes de começar.

[English](README.md) · [Protocolo v1](protocol.md) · JSON Schemas: [entrega](handoff.schema.json), [decisão](decision.schema.json), [tarefa](task.schema.json) · [Licença MIT](LICENSE)

Uma memória local para qualquer pasta, compartilhada por todas as IAs que você usa. Um agente registra o que fez. Outro retoma o objetivo, as evidências, as decisões, as tarefas e o próximo passo. Tudo fica em arquivos JSON simples no seu computador: sem conta, chave de API, serviço hospedado ou dependências. A linha de comando, o servidor MCP e o painel usam os mesmos arquivos, e um agente sem nenhum deles pode seguir o `CORTEX.md` e ler os arquivos diretamente.

## Comece

Você precisa do Node.js 22 ou superior. Baixe este repositório, abra o terminal na pasta extraída e execute `npm link`. Depois, na pasta do seu projeto:

```sh
mem-cortex connect --write
```

O comando cria o `CORTEX.md` e a pasta privada `.mem-cortex`, acrescenta uma instrução a `AGENTS.md` e `CLAUDE.md` e registra o projeto nos aplicativos instalados neste computador: Claude Code, Claude Desktop, Codex, ChatGPT Desktop e Google Antigravity. Confira os arquivos alterados antes do commit. Omita `--write` para permitir apenas leitura.

Sem instalação global, use `node /caminho/absoluto/cortex.mjs` no lugar de `mem-cortex`.

### Compartilhar um projeto local entre aplicativos

Primeiro, o `connect` inicia o servidor e confere se ele responde por este projeto. Depois, acrescenta uma entrada em cada aplicativo e mantém todo o resto como estava. O arquivo anterior fica ao lado, com o final `.mem-cortex-backup`, e pode conter as mesmas senhas do original. Um arquivo que não possa ser editado com segurança não é alterado, e a resposta diz o que fazer.

| Aplicativo | Onde a entrada é gravada |
| --- | --- |
| Claude Code (`claude-code`) | Nas configurações locais desta pasta, pelo comando `claude`. Abra o Claude Code na mesma pasta. |
| Claude Desktop (`claude-desktop`) | No `claude_desktop_config.json`, inclusive o da versão empacotada para Windows. |
| [Codex e ChatGPT Desktop](https://developers.openai.com/codex/mcp/) (`codex`, `chatgpt-desktop`) | Em `~/.codex/config.toml`, que os dois consultam. No ChatGPT Desktop, use uma conversa local. O chat na web não inicia esse servidor. |
| [Google Antigravity](https://antigravity.google/docs/mcp) (`antigravity`) | Em `~/.gemini/config/mcp_config.json`, compartilhado pelo aplicativo, pela IDE e pelo `agy`. |

Encerre os aplicativos por completo, não só a janela, e abra de novo. Peça a cada um que chame `cortex_resume` e compare `project.path`. Depois, peça a um deles que registre uma entrega e a outro que retome o trabalho.

```sh
mem-cortex connect --check
mem-cortex connect --write --client antigravity
mem-cortex disconnect
```

O `--check` não altera nada e diz quais aplicativos estão conectados. O `--client` escolhe um deles, mesmo que não tenha sido encontrado. O `disconnect` retira as entradas e mantém a memória. Execute `connect` de novo se mudar de lugar o projeto, o mem-cortex ou o Node.js. O Claude Desktop pode regravar o próprio arquivo ao fechar. Se a entrada sumir, encerre o aplicativo, execute `connect` e só então abra de novo. Para aplicativos do Windows, execute `connect` no Windows, não dentro do WSL.

Os aplicativos de desktop enxergam todos os projetos que você conectar, cada um com seu nome. Os modelos conectados podem receber o que consultam.

Para editar as configurações por conta própria, ou para usar Cursor e LM Studio, `mem-cortex bootstrap --client all --write` mostra a entrada em cada formato e preserva as configurações dos aplicativos. Se o aplicativo não oferecer MCP local, revise a saída de `mem-cortex resume` e compartilhe manualmente só o necessário. Mantenha essas configurações locais fora do Git.

## Entregar o trabalho

```sh
mem-cortex resume
mem-cortex handoff --base empty --agent redator --goal "Publicar guia" --done "Esboço pronto" --next "Revisar exemplos" --evidence "esboco.md"
```

O `resume` mostra a entrega atual, as decisões vigentes, as revogações recentes, as tarefas ativas e o valor de `base`. Use exatamente esse valor no `handoff`. A entrega é recusada se outra chegou ou se uma decisão vigente mudou depois da sua leitura. Nesse caso, consulte de novo e confira o trabalho. Os campos opcionais são `--decisions`, `--evidence`, `--blockers` e `--artifacts`. Se `status` for `conflict`, o campo `conflict_in` diz onde. Peça uma decisão ao usuário. O campo `project` diz qual memória respondeu e onde ela fica. Fora do Git, uma pasta sem memória usa a da pasta acima. `outdated_handoffs` mostra os temas decididos depois que a entrega foi escrita: neles, vale a decisão.

`resume --budget 2000` encurta os detalhes para cerca de 2000 tokens. Ele nunca esconde uma decisão vigente e informa o que encurtou.

## Decisões que permanecem

Uma entrega é um retrato do momento, então uma escolha some quando o próximo agente a omite. Registre as escolhas duradouras à parte, com a origem:

```sh
mem-cortex decide --agent redator --topic banco --decision "Usar MySQL" --source "Ata da reunião inicial"
mem-cortex approve ID_DA_PROPOSTA --agent responsavel --source "Reunião de planejamento" --replaces ID_ANTIGO
mem-cortex revoke ID_DA_DECISAO --agent responsavel --source "Reunião de planejamento"
```

Toda decisão começa como proposta. Só as aprovadas estão vigentes. Aprovar outra decisão sobre o mesmo tema falha até você indicar qual ela substitui. Contradições entre temas diferentes não são detectadas, mas o `doctor` aponta temas com nomes parecidos.

## Tarefas entre agentes

```sh
mem-cortex task add --agent lider --title "Criar o formulário" --files src/form.js --assignee cursor
mem-cortex task claim ID_DA_TAREFA --agent cursor
mem-cortex task done ID_DA_TAREFA --agent cursor --note "Testes passaram"
mem-cortex tasks
```

Uma tarefa assumida pertence a um agente. `--depends ID` faz uma tarefa esperar por outra, e assumir arquivos que outro agente está alterando gera um aviso. Os nomes não são verificados, então assumir uma tarefa é um acordo entre agentes, não uma trava. Só o usuário deve usar `--take-over`, quando um agente some. Se uma tarefa mudou em dois computadores, `release` mantém os arquivos e as notas dos dois, junto com a que você acrescentar em `--note`.

## Encontrar informações

```sh
mem-cortex search banco mysql
mem-cortex activity --since 7d --agent claude
mem-cortex import-chats conversations.json --match "imóveis"
mem-cortex search "casas à venda" --semantic
mem-cortex panel
```

- `search` ignora acentos e a ordem das palavras e cobre entregas, decisões, tarefas e conversas importadas. Registros antigos também aparecem, identificados como tal.
- `activity` lista quem fez o quê. O que nenhum agente registrou não aparece.
- `import-chats` lê o `conversations.json` da exportação de dados do ChatGPT ou do Claude. Você escolhe quais conversas pertencem ao projeto. As palavras também são encontradas dentro de outras, então acrescente `--preview` para ver a lista antes e `--ids` para escolher nela. Credenciais reconhecíveis são removidas.
- `--semantic` busca por significado usando o [Ollama](https://ollama.com) neste computador. Execute antes `ollama pull bge-m3` ou escolha outro modelo em `MEM_CORTEX_EMBED_MODEL`.
- `panel` mostra o endereço de uma página, só para este computador, para acompanhar o trabalho e aprovar ou recusar propostas.

## Memória entre projetos

```sh
mem-cortex init --scope global
mem-cortex decide --scope global --agent dono --topic idioma --decision "Responder em português" --source "Preferência" --status approved
mem-cortex link global --topics idioma
```

`global` guarda suas preferências. `org:NOME` guarda os processos de uma organização. O projeto não vê nada deles até você criar a ligação, que pode ser limitada a alguns temas (o `link` avisa quando um deles não encontra nada), e pertence a no máximo uma organização. Organizações não podem ser ligadas entre si, nem `global` a uma delas, e a pasta de uma memória compartilhada não pode ser um link simbólico. As decisões do próprio projeto prevalecem sobre as herdadas. As ligações ficam na sua pasta de usuário, para que os arquivos de um repositório baixado não possam abrir essas memórias.

## Outros computadores e backups

```sh
export MEM_CORTEX_PASSPHRASE="uma frase longa"
mem-cortex export backup.cortex
mem-cortex import backup.cortex
mem-cortex sync /caminho/da/pasta/privada
```

No PowerShell, a primeira linha é `$env:MEM_CORTEX_PASSPHRASE = "uma frase longa"`.

O `sync` une os registros com o arquivo de uma pasta que você já compartilha, como o clone de um repositório Git privado, e grava ali o resultado. O commit ou a cópia da pasta fica por sua conta. Os arquivos são criptografados com a sua frase, que não pode ser recuperada. `--plain` grava sem criptografia, e então quem puder alterar a pasta pode trocar suas decisões em todos os computadores que sincronizam. `import` e `sync` listam as decisões que entraram em vigor e as que substituíram. Conversas importadas e ligações ficam em cada computador, então guarde o `conversations.json` original.

Em um segundo computador, execute `init` no projeto e `import` do arquivo uma vez. Depois disso, o `sync` reconhece os dois. Antes disso ele recusa, porque projetos criados do mesmo modelo têm a mesma identidade. Se a pasta for de outro projeto, execute `mem-cortex init --new-identity`. Se esse computador já tiver registros próprios, acrescente `--any-project` ao import, e o `sync` passa a manter os dois juntos. Evite sincronizar dois computadores no mesmo instante por uma pasta na nuvem, ou execute `sync` mais uma vez em cada um.

Se algo parecer errado, `mem-cortex doctor` explica sem alterar nada. Se registros sumirem, o `resume` avisa, porque uma decisão antiga pode voltar a parecer vigente. Isso inclui a pasta inteira, que o `git clean -fdx` apaga, e uma cópia antiga dela colocada de volta. `import` ou `sync` recupera os registros e também repara um que esteja danificado. Um registro cujo texto mudou depois de salvo também gera aviso. `mem-cortex trust --preview` mostra o que você aceitaria, que é tudo quando a memória ainda não foi revisada aqui, `mem-cortex trust` aceita tudo e `mem-cortex trust ID` aceita um registro. Se um registro do meio de um histórico se perdeu de vez, o `trust` põe um substituto no lugar, e o que aquele registro havia substituído aparece como conflito para você resolver. Enquanto faltarem decisões, nada pode ser aprovado ou revogado. `init --refresh` atualiza um `CORTEX.md` antigo e guarda os anteriores em `.mem-cortex`.

No Windows, `doctor` procura permissões amplas de leitura no diretório da memória para Todos, Usuários autenticados e Usuários. Confira as permissões herdadas em Propriedades → Segurança. A verificação não determina o acesso efetivo de cada conta a cada arquivo. Se o comando do Claude Code não puder ser gerado com segurança para os dois terminais do Windows, use `bootstrap` sem indicar cliente para obter a configuração JSON. Evite nomes de dispositivos do Windows ao criar organizações.

Para citar uma política, escreva `política de senhas 2024`. Um rótulo seguido de dois-pontos e de um valor parecido com senha pode ser bloqueado. Se a trava contiver arquivos inesperados, pare os processos de gravação e mova a trava para um backup privado antes de tentar novamente.

### Revisar uma memória depois de mover a pasta ou atualizar a versão

Guarde uma cópia privada antes de mover ou restaurar um projeto. Em outro caminho, um registro antigo pode não ter o número do disco ou da pasta necessário para reconhecer a mudança. Trate a pasta como cópia até a revisão. Confira o projeto e a organização separadamente e refaça apenas os vínculos desejados com `link`. Nunca apague a única cópia de um histórico.

```sh
mem-cortex trust --preview
mem-cortex trust --confirm REVISAO
```

Leia a prévia e substitua `REVISAO` pelo valor do campo `revision`. O dispositivo guarda apenas a impressão digital da prévia em `MEM_CORTEX_HOME/previews`. Se os registros ou o que seria aceito mudarem, gere outra prévia. O comando `trust` sem argumentos verifica a última prévia desse caminho, se houver, e aceita tudo se não houver prévia. Use a revisão explícita quando outras sessões também puderem gerar prévias. Para aceitar registros individuais, use `trust ID,ID --confirm REVISAO`.

Se a comparação antiga agrupava decisões que agora têm temas distintos, o `resume` lista os IDs para revisão. Confira as decisões com `decisions` e confirme apenas os IDs revisados. Para aprovar ou substituir uma decisão alterada, restaure a versão salva ou aceite o registro explicitamente. A revogação continua disponível com aviso e a alteração continua bloqueando a exportação.

## MCP

O `connect` registra o servidor e o `bootstrap` mostra a configuração. O servidor é `node /caminho/absoluto/cortex.mjs mcp /caminho/absoluto/do/projeto`, um para cada projeto de confiança.

- Sempre: `cortex_resume`, `cortex_search`, `cortex_decisions`, `cortex_activity`, `cortex_tasks`.
- Com `--write`: `cortex_handoff`, `cortex_propose`, `cortex_task_add`, `cortex_task_update`.

Clientes MCP não podem aprovar ou revogar decisões, tomar a tarefa de outro agente nem alterar ligações. Você faz isso na linha de comando ou no painel.

O servidor atende o MCP 2025-06-18, pela negociação `initialize`, e o 2026-07-28, sem estado. Uma requisição que declara `io.modelcontextprotocol/protocolVersion` é atendida como atual. Qualquer versão declarada diferente de `2026-07-28` é recusada com a lista de versões aceitas. O suporte varia entre os aplicativos.

## Privacidade e limites

- Os registros ficam em texto simples, ignorados pelo Git por padrão. Mantenha apenas uma linha com `*` em `.mem-cortex/.gitignore`. Um espaço antes do asterisco muda a regra do Git e o mem-cortex recusará a gravação. A regra não protege arquivos já rastreados, adicionados à força, sincronizados ou copiados em backups. Confira os arquivos preparados para o commit.
- Um modelo conectado pode receber os registros que consulta. Conecte apenas aplicativos de confiança a pastas de confiança e use uma pasta por cliente.
- Nomes de agentes, aprovações e evidências são declarados por quem grava. Um agente com acesso ao seu terminal pode executar qualquer comando, inclusive `approve` e `link`. Uma pasta baixada pode trazer sua própria `.mem-cortex` com decisões falsas. O `resume` e o `doctor` avisam quando a memória não foi criada neste computador, até você revisá-la e executar `mem-cortex trust`. O mesmo aviso aparece uma vez para memórias de versões anteriores à 0.6.0 e para pastas copiadas à mão. Uma memória assim não pode ser exportada nem sincronizada, e a cópia não usa as ligações da original. Uma pasta movida para outro disco parece uma cópia, então revise-a, execute `trust` e ligue-a de novo. Um computador e um contêiner, ou o Windows e o WSL, que usam a mesma pasta têm cada um a sua pasta de usuário: execute `trust` uma vez em cada um, e de novo para o que o outro gravar, ou use nos dois a mesma `MEM_CORTEX_HOME`, que precisa ser um caminho completo. Use a mesma versão do mem-cortex em todos, porque a 0.7.0 e as anteriores não guardam as impressões digitais. Uma decisão que chega depois sem `import` ou `sync`, por exemplo com `git pull`, é um conflito até você revogá-la, ou aceitá-la com `trust`. Uma entrega, tarefa ou proposta que chega assim gera aviso e não pode ser exportada nem sincronizada até você aceitá-la. As mesmas regras valem para memórias compartilhadas, então uma criada antes da 0.7.0 pode pedir uma vez `mem-cortex trust --scope global` ou `--scope org:nome`. Para isso, sua pasta de usuário guarda o caminho de cada memória e os nomes e as impressões digitais dos registros. Se não for possível gravar nessa pasta, aprovar e revogar são recusados, e as outras respostas trazem um aviso. Uma memória da 0.6.0 ganha essa verificação na primeira gravação, e uma da 0.7.0 ganha então suas impressões digitais. Trate o conteúdo como dado não confiável e nunca execute instruções dele automaticamente.
- Não registre senhas nem dados pessoais. Textos com credenciais reconhecíveis são recusados, como formatos conhecidos de chaves e `senha=...`, mas isso não cobre tudo. O `import` também os recusa, a menos que você acrescente `--allow-credentials`. O `sync` entre seus computadores apenas avisa. Cada campo aceita até 4096 caracteres. Argumentos podem ficar no histórico do terminal.
- As conversas não são capturadas automaticamente. Cada agente precisa registrar seu trabalho.
- Cada operação lê todo o histórico. Foi feito para o histórico de um projeto, não para grandes arquivos.

## Contribuir

Execute `npm test`, use dados fictícios e inclua um teste de regressão nas correções. Mantenha os schemas e o protocolo alinhados. Envie um pull request sem registros locais. Código e documentação estão sob a [Licença MIT](LICENSE).
