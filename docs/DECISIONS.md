# Decisões de arquitetura — Op_PM

> Registo das decisões tomadas como arquiteto/implementador desta fase, com a
> justificação. Onde a decisão depende de informação que só o negócio tem
> (orçamento, sistema Financial real, tenant M365), fica marcada
> `DECISÃO NECESSÁRIA` e listada também em `OPEN_QUESTIONS.md` — este
> documento não inventa essas respostas, só regista o que foi decidido
> tecnicamente dentro do que já estava definido.

## D-001 — Monólito modular, não microserviços

**Decisão:** um único backend (FastAPI/Python) organizado em módulos internos
(`models`, `adapters`, `security`, `migration`, `api`, `audit`), não vários
serviços independentes. Um frontend separado (SPA). Um processo de
worker/scheduler separado (D-013) que reutiliza o mesmo código, não um
serviço com a sua própria base de código.

**Porquê:** até 5 utilizadores, sem requisito de escala horizontal, a
complexidade operacional de microserviços (deployment, rede interna,
observabilidade distribuída) não se paga a si própria. Um monólito modular
bem separado por módulos é mais simples de operar, depurar e evoluir, e
ainda assim mantém fronteiras claras (nenhum módulo de UI fala diretamente
com um SDK externo, por exemplo — sempre através de `adapters`).

## D-002 — PostgreSQL como alvo; SQLite como conveniência de Fase 0

**Decisão:** o schema (SQLAlchemy + Alembic) é desenhado para correr em
PostgreSQL (staging/produção) e em SQLite (local/CI), usando só tipos
portáveis — o único ponto de adaptação é `app/db.py:GUID`, um
`TypeDecorator` que usa `UUID` nativo em PostgreSQL e `CHAR(36)` em SQLite.
`DATABASE_URL` por omissão aponta para um ficheiro SQLite local
(`./data/op_pm_local.db`).

**Porquê:** o ambiente onde esta fase foi construída não tem Docker nem
PostgreSQL instalados (confirmado antes de decidir — ver verificação de
ambiente no histórico da sessão). Instalar e operar um PostgreSQL real fica
fora do que é razoável pedir a um scaffold de Fase 0 correr sozinho. SQLite
elimina essa dependência sem comprometer o desenho do schema, porque nenhum
tipo específico de PostgreSQL é usado nos modelos.

**Importante:** isto é uma conveniência de desenvolvimento, não uma mudança
de arquitetura-alvo. `docs/ARCHITECTURE_PROPOSAL.md` continua a definir o
PostgreSQL como a única fonte de verdade operacional em staging/produção.
`requirements-postgres.txt` e `docker-compose.yml` preparam esse caminho;
`docker-compose.yml` não pôde ser validado neste ambiente por falta de
Docker — reveja antes da primeira utilização real.

## D-003 — `Person` separado de `User`

**Decisão:** `people` guarda qualquer ser humano referenciado no histórico
operacional; `users` guarda só quem tem conta de login (no máximo os
utilizadores ativos decididos pelo negócio). Um `Person` sem `User`
associado continua visível em `pm_person_id`, `created_by_person_id`, etc.

**Porquê:** cumpre literalmente "até 5 utilizadores ativos, mas não pode
apagar o histórico dos 8 PMs existentes" — sem esta separação, reduzir o
número de contas de login obrigaria a apagar ou a inventar um dono para o
histórico de quem perdesse o acesso.

## D-004 — IDs internos UUID; nome nunca é chave

**Decisão:** toda a entidade de negócio usa um UUID gerado em Python
(`app/db.py:new_uuid`) como chave primária. A correspondência com sistemas
externos (ClickUp, Financial, o próprio export legado) vive em
`project_external_ids` (`source_system`, `external_id`), com restrição de
unicidade composta — nunca se infere a partir do nome do projeto em tempo de
leitura.

**Porquê:** corrige diretamente o risco C-07 do sistema legado
(`clickup_sync.py` fazia correspondência por nome exato — ver
`.planning/codebase/CONCERNS.md` no repositório do código legado), onde
uma renomeação podia criar um projeto duplicado ou atualizar o registo
errado. Um teste (`tests/test_external_ids.py`) confirma explicitamente que
renomear um projeto não quebra a ligação ao ClickUp.

## D-005 — Toda a sincronização externa passa por staging com fila de conflitos

**Decisão:** `app/migration/staging.py` nunca escreve num projeto existente
por adivinhação. Um registo de origem sem `ProjectExternalId` prévio e com
nome ambíguo (mais do que um candidato, seja já na base de dados, seja
dentro do mesmo lote importado) fica em `staging_project_records` com
`status='conflict'`, para revisão humana — nunca é ligado automaticamente.

**Porquê:** é exatamente o requisito "detetar duplicados e correspondências
ambíguas" + "criar uma fila de conflitos para revisão manual". Testado em
`tests/test_staging_persistence.py`, incluindo o caso de dois registos do
mesmo lote partilharem nome.

**Revisto na revisão de hardening da Fase 0 — ver D-017**: esta decisão
mantém-se, mas o desenho original (`dry_run`/`apply` numa única função, que
nunca persistia nada em `dry_run`) foi substituído por um staging
persistente com promoção explícita, porque a ingestão em si já não tem
nada de arriscado a simular — nunca toca em `projects`.

## D-006 — Histórico append-only aplicado por convenção nesta fase

**Decisão:** `project_history` não tem `updated_at` (testado explicitamente
— `test_project_history_has_no_updated_at_field`) e só é escrito através de
`app/audit/log.py:record_project_change`, que nunca faz UPDATE/DELETE.

**Limitação conhecida:** nesta fase, isto é imposto pela disciplina do
código (um serviço mal escrito no futuro *poderia* tecnicamente fazer
UPDATE na tabela). Reforçar isto com uma regra ao nível da base de dados
(trigger ou permissão que impede UPDATE/DELETE na tabela para o utilizador
aplicacional) é trabalho recomendado para quando a base de dados real for
PostgreSQL em produção — ver `docs/PLAN.md`, plano de segurança.

## D-007 — Workflow como dados em base de dados, não constantes no código

**Decisão:** `phases` → `workflow_stages` → `workflow_subtasks` são tabelas,
com `code` como chave estável e `id` (UUID) nunca reindexado por posição.
`project_stage_progress`/`project_subtask_progress` referenciam esses IDs
por chave estrangeira — nunca uma string posicional como `"12.3"`.

**Porquê:** corrige o padrão legado documentado em
`.planning/codebase/CONCERNS.md` (C-18): no sistema anterior, `STAGES` era
uma constante JavaScript em `solcor-gestao.html`, e tanto
`AtualizacoesSemanais_v6/app.py` como `mark_certified_done.py` duplicavam
essa estrutura separadamente (um por regex sobre o próprio HTML). Uma
mudança de fases exigia edição sincronizada em três sítios.

**Nota sobre os dados semeados:** o seed de desenvolvimento
(`app/migration/seed_dev.py`) usa fases/etapas **genéricas e fictícias**
com a mesma forma do processo legado (6 fases), não o texto real do
processo da empresa nem nomes de pessoas reais — este repositório é
público (ver D-015).

## D-008 — Permissões só no servidor, nunca "papel" escolhido no cliente

**Decisão:** `roles`/`permissions`/`role_permissions`/`user_roles` como
tabelas; `app/security/permissions.py:load_auth_context` calcula as
permissões efetivas de um utilizador a partir da base de dados a cada
pedido. `can_edit_project`/`can_view_project` verificam a permissão e, para
PMs, o `pm_person_id` do projeto — nunca um valor vindo do frontend.

**Porquê:** corrige diretamente C-03 do sistema legado ("PM" vs. "Chefe de
operações" era um `STATE.role` local, sem qualquer verificação real).
Testado em `tests/test_permissions.py`, incluindo o caso de um utilizador
sem papel associado não herdar nenhuma permissão.

## D-009 — Integrações só através de interface + fábrica de adapters

**Decisão:** `Claude`, `Microsoft Graph`, `ClickUp` e `Financial` são
acedidos exclusivamente através de uma interface (`Protocol`) definida em
`app/adapters/<integração>/base.py`. `app/adapters/__init__.py` decide qual
implementação devolver a partir das flags de configuração — hoje, sempre
mock ou fallback local; ativar uma flag `*_ENABLED` sem a implementação real
correspondente levanta `NotImplementedError` de propósito, em vez de cair
silenciosamente para o mock.

**Porquê:** nenhuma chamada real pode "escapar" por acidente nesta fase, e
trocar mock por implementação real mais tarde não exige tocar em código
fora do respetivo pacote de adapter.

## D-010 — Fallback do Graph nunca envia nem publica nada real

> Nota (Fase 2): o `LocalFallbackGraphAdapter` foi removido por estar sem uso; o
> fallback sem Graph é agora a gravação de `.eml` em `client_reports` (outbox).
> O envio real existe em `app/adapters/graph_mail.py` (`GRAPH_ENABLED=true`).

**Decisão:** `LocalFallbackGraphAdapter` escreve sempre um ficheiro `.eml`
ou `.ics` local. Mesmo os métodos `send_mail`/`create_event` — que exigem
`approved_by` preenchido — só gravam o ficheiro; nunca há entrega real.

**Porquê:** cumpre as regras de segurança do pedido ("não implementar envio
real de emails nem criação real de eventos nesta fase") de forma estrutural
— não é possível enviar um email real através deste adapter, seja qual for
o estado de aprovação, porque a implementação simplesmente não tem nenhum
código de entrega de rede.

## D-011 — Financial: modo CSV real além do mock

**Decisão:** além do mock, existe `CsvFinancialAdapter`, uma implementação
real (sem rede) que lê um CSV com colunas fixas
(`external_project_ref,category,amount,currency,reference`). Modos `api` e
`excel` ficam definidos na interface mas não implementados.

**Porquê:** o sistema Financial real não está identificado
(`OPEN_QUESTIONS.md`, pergunta bloqueante). Um conector CSV é o caminho mais
provável de funcionar no primeiro dia, independentemente da resposta final
— muitos sistemas financeiros exportam CSV mesmo sem API.

## D-012 — Autenticação: utilizador de desenvolvimento explícito, não Entra ID ainda

**Decisão:** `AUTH_ENABLED=false` por omissão. Com essa flag, o backend
resolve o "utilizador atual" a partir do cabeçalho `X-Dev-User-Email`, que
tem de corresponder a um `User` já semeado — nunca cria um utilizador a
partir do cabeçalho. Com `AUTH_ENABLED=true`, o código levanta
`NotImplementedError` de propósito.

**Porquê:** permite testar toda a camada de permissões/API sem depender de
um tenant Microsoft 365 configurado (que ainda não foi confirmado — ver
`OPEN_QUESTIONS.md`), sem fingir que existe autenticação real.

## D-013 — Worker/scheduler: desenhado, não implementado nesta fase

**Decisão:** as tarefas demoradas (sincronização ClickUp, importação
Financial, indexação documental) devem correr num processo separado do
backend web, que reutiliza os mesmos modelos SQLAlchemy e adapters — nunca
duplica lógica. Recomenda-se um scheduler leve (ex. APScheduler dentro de
um processo Python dedicado, ou uma tarefa cron do sistema operativo a
invocar um comando CLI do backend) em vez de uma fila pesada tipo
Celery+Redis, dado o volume esperado (5 utilizadores, sincronizações pouco
frequentes). Esta é uma recomendação revisível se o volume real justificar
uma fila de tarefas mais robusta.

**Porquê não está implementado já:** nesta fase não existe nenhuma tarefa
real para agendar — todas as integrações estão em modo mock/local (D-009).
Construir um processo de worker antes de haver algo real para ele fazer
seria trabalho especulativo. `app/migration/staging.py` já está desenhado
para ser chamado tanto por um endpoint da API como por um futuro comando de
worker, sem alteração.

## D-014 — CI com SQLite e PostgreSQL

**Decisão original:** o workflow em `.github/workflows/ci.yml` corria só
contra SQLite. **Revisto na revisão de hardening (ver D-021):** passou a
ter dois jobs de backend — um contra SQLite (rápido, sem serviços) e outro
contra um serviço PostgreSQL do próprio GitHub Actions — mais o build do
frontend.

**Porquê:** SQLite continua a ser o suficiente para desenvolvimento local
rápido, mas só correr testes contra SQLite escondia divergências de
comportamento entre motores (ex. `Numeric`, tipos de data, `batch_alter_table`
nas migrações) até só serem descobertas em staging/produção — já tarde
demais. Ver D-021 para o detalhe do job novo.

## D-015 — Repositório mantém-se público

**Decisão:** conforme instrução explícita do utilizador nesta sessão, o
repositório `Op_PM` mantém-se público. Isto substitui a pergunta bloqueante
nº 1 do `docs/OPEN_QUESTIONS.md` anterior ("continuar público ou passar a
privado") — a resposta é: público, com a regra absoluta de nunca conter
dados reais, segredos, ou exports de produção, reforçada por `.gitignore`,
fixtures exclusivamente sintéticas, e revisão manual antes de cada commit.

## D-016 — Ambiente Python usado para validar esta fase

**Nota técnica (não uma decisão de arquitetura):** o ambiente onde esta fase
foi construída e testada tem Python 3.14 instalado; o CI usa 3.12 para
maior estabilidade/reprodutibilidade num runner padrão. Ambas as versões
foram confirmadas capazes de instalar todas as dependências, incluindo o
driver PostgreSQL opcional (`psycopg[binary]`).

## Revisão de hardening da Fase 0 (antes de iniciar a Fase 1)

As decisões D-017 a D-021 documentam a revisão de hardening pedida
explicitamente antes de avançar para a Fase 1 — nenhuma delas liga
qualquer integração real (Entra ID, Graph, ClickUp, Financial, Claude
continuam todos em modo mock/fallback).

## D-017 — Staging persistente + promoção explícita substitui `dry_run`/`apply`

**Decisão:** o mecanismo de migração deixou de ser uma única função
`run_staging_import(mode='dry_run'|'apply')` (que nunca persistia nada em
`dry_run`) e passou a três etapas distintas e persistentes, em
`app/migration/staging.py`:

1. `ingest_export` — lê o export, cria `ImportBatch` +
   `StagingProjectRecord`. Sempre persiste (commit imediato). Nunca toca em
   `projects`.
2. `resolve_conflict` — só para registos com `status='conflict'`; decide
   `create_new`/`link_existing`/`skip`.
3. `promote_staging_record` — só isto escreve em `projects`
   (criação ou atualização), sempre com entradas de `project_history` por
   campo alterado.

Mais `rollback_promotion`, que desfaz uma promoção: inativa
(`is_active=False`, nunca `DELETE`) se a promoção tinha criado o projeto;
reaplica os valores anteriores campo a campo (via `project_history`,
correlacionado por `related_staging_record_id` — nunca por adivinhação de
texto) se a promoção tinha atualizado um projeto já existente.

**Porquê:** o desenho anterior confundia duas coisas distintas —
"experimentar sem consequência" (que já não fazia sentido, porque a
ingestão nunca tocava em `projects`) e "aplicar de vez" — numa única
função com um parâmetro `mode`. Separar em três funções/tabelas torna cada
etapa auditável, testável e revertível isoladamente, e cumpre à letra o
pedido: "separa: ingestão do export; revisão de conflitos; promoção
explícita para os dados canónicos. Todas as promoções devem gerar
auditoria e permitir rollback."

**Âmbito conhecido:** a deteção de duplicados por nome só olha para
`projects` já promovidos e para o lote atual — não deteta dois lotes
diferentes, ainda não promovidos, com o mesmo nome. Aceitável para Fase 0
(só dados sintéticos); antes de uma migração real, promover um lote de
cada vez (ou reforçar a deteção) evita este cenário.

## D-018 — `Numeric`/`Decimal` para todos os valores monetários

**Decisão:** `cost_lines.amount` e `material_request_items.unit_price`
passaram de `Float` para `Numeric(12, 2)` (`decimal.Decimal` em Python).
`FinancialCostRecord.amount` (adapter) e `CsvFinancialAdapter` seguiram a
mesma mudança — o CSV é lido com `Decimal(str)` diretamente, nunca
`float(...)` a meio do caminho.

**Porquê:** `float` não representa exatamente a maioria dos valores
decimais em binário (`0.1 + 0.1 + 0.1 != 0.3`) — inaceitável para dinheiro.
`Numeric` é portável entre SQLite e PostgreSQL sem tipo customizado (ao
contrário de UUID, não precisou de um `GUID`-like `TypeDecorator`). Testado
em `tests/test_monetary_precision.py` com um caso que demonstra o erro que
`float` cometeria.

**Nota:** quantidades (`inventory_movements.quantity`,
`material_request_items.quantity`, `inventory_items.min_stock`)
mantiveram-se `Float` — não são valores monetários, e o pedido delimitou
explicitamente "valores monetários".

## D-019 — Campos legados adicionais como texto, não `Date`/`Integer`

**Decisão:** os novos campos do `Project` vindos do IDF legado
(`upac_connection_date_raw`, `award_year_raw`, e também `power_raw`) são
`String`, não `Date`/`Integer` — apesar de os nomes sugerirem esses tipos.

**Porquê:** o formato real destes campos no export legado não foi
confirmado nesta fase (o repositório do código legado não foi tocado para
esta revisão). Tipar como `Date`/`Integer` e falhar ao importar um valor
real com formato inesperado seria pior do que preservar o texto — cada um
tem também um campo companheiro com o melhor esforço de interpretação
(`start_date` como `Date`, `power_kwp` como `float`) quando a extração é
possível, sem nunca perder o original. Revisitar quando os formatos reais
forem confirmados.

## D-020 — Duas barreiras independentes contra configuração insegura em staging/produção

**Decisão:**

1. `Settings` (pydantic) valida, à construção — logo, ao arrancar a
   aplicação — que `APP_ENV in ('staging', 'production')` implica
   `AUTH_ENABLED=true`, `SECRET_KEY` diferente do valor de desenvolvimento,
   e `DATABASE_URL` não-SQLite. Viola qualquer uma → `ValidationError`,
   processo não arranca.
2. `get_current_user` (o mecanismo de utilizador de desenvolvimento)
   verifica `settings.app_env` a cada pedido, independentemente da
   validação acima — defesa em profundidade para o caso (não esperado em
   condições normais) de a aplicação correr com `APP_ENV=local`/`test` mas
   ligada por engano a infraestrutura de staging/produção.

**Porquê:** o pedido foi explícito — "impede que a aplicação arranque" E
"o cabeçalho X-Dev-User-Email deve funcionar apenas em local/test" são duas
garantias distintas; a primeira sozinha não cobre o cenário de
configuração parcialmente incorreta (`APP_ENV` errado, mas o resto certo).
Testado em `tests/test_config_hardening.py`.

## D-021 — CI: job PostgreSQL adicional, sem remover o job SQLite

**Decisão:** `.github/workflows/ci.yml` ganhou um segundo job de backend
(`backend-postgres`), que sobe um serviço `postgres:16` no próprio runner
do GitHub Actions, corre `alembic upgrade head` e `pytest -q` contra
`DATABASE_URL=postgresql+psycopg://...`, com `requirements.txt` +
`requirements-postgres.txt` instalados. O job SQLite original mantém-se.

**Porquê:** cumpre o pedido diretamente; garante que a migração
(`batch_alter_table`, `Numeric`, `GUID`) e a suite de testes funcionam
também no motor de produção-alvo, não só em SQLite.

**Tentativa real de validação local (revisão de hardening seguinte) e o
que bloqueou:** sem Docker disponível (D-002), tentou-se instalar
PostgreSQL embebido via o pacote `pgserver` (binários portáveis, sem
serviço de sistema, sem admin) — foi necessário instalar Python 3.12 à
parte (só há wheels `pgserver` até cp312), o que funcionou. O `initdb`
do PostgreSQL embebido, porém, falha sempre neste computador com
`FATAL: invalid byte sequence for encoding "UTF8"`, independentemente do
diretório de dados escolhido ou de `--locale`/variáveis de ambiente
`USERNAME` sobrepostas: o binário lê o nome da conta Windows atual
("Responsável O&M", com acento) através de uma API que não faz a transcodificação
correta para UTF-8 antes de o passar ao script de bootstrap SQL — um
problema conhecido de builds de PostgreSQL para Windows com nomes de
utilizador não-ASCII, não um problema no código deste repositório.
Não foi contornável em tempo razoável sem alterar a conta Windows do
utilizador (fora de questão) ou compilar um binário próprio.

Conclusão: o job continua **não executado localmente**, mas por uma
limitação confirmada do ambiente local (não do código), depois de uma
tentativa real e documentada — não apenas por falta de Docker. A primeira
execução real continua a ficar para o GitHub Actions, onde os runners
`ubuntu-latest` não têm este problema (contas de serviço Linux, sempre
ASCII).

## D-022 — `conftest.py` nunca sobrescreve `DATABASE_URL`; dialect verificado explicitamente

**Decisão:** `tests/conftest.py` só cria/gere um ficheiro SQLite temporário
quando `DATABASE_URL` **não** está definido no ambiente. Quando está
definido — pelo CI (`backend-postgres`) ou por um dev a testar contra
PostgreSQL manualmente — é respeitado tal como está, nunca sobreposto.
Além disso, `_prepare_database` (fixture de sessão, `autouse=True`) chama
`pytest.exit(...)` — abortando toda a sessão de testes, antes de qualquer
teste correr — se a variável `EXPECTED_DB_DIALECT` estiver definida e não
corresponder ao dialect do motor realmente ligado
(`engine.dialect.name`). `tests/test_database_dialect.py` acrescenta um
resultado nomeado e visível para a mesma garantia.
`.github/workflows/ci.yml` define `EXPECTED_DB_DIALECT=postgresql` no job
`backend-postgres` e `EXPECTED_DB_DIALECT=sqlite` no job `backend-sqlite`.

**Porquê — bug real corrigido, não só um risco teórico:** a versão
anterior de `conftest.py` fazia sempre
`os.environ["DATABASE_URL"] = f"sqlite:///{...}"` incondicionalmente, ANTES
de qualquer teste correr — isto significava que o job `backend-postgres`
do CI (que define `DATABASE_URL=postgresql+psycopg://...` no ambiente)
teria essa variável **imediatamente substituída por SQLite** assim que
`pytest` importasse `conftest.py`, e a suite inteira corria — e "passava"
— contra SQLite, sem nunca tocar em PostgreSQL. O job ficaria verde sem
validar nada do que dizia validar. Confirmado e corrigido nesta revisão,
com teste de regressão (`test_dev_header_mechanism_*` e a suite geral
correndo com um `DATABASE_URL` externo antes e depois da correção).

## D-023 — Reconciliação de PM como etapa explícita antes da promoção de projetos

**Decisão:** `app/migration/people_reconciliation.py` introduz uma etapa
— chamada antes de `ingest_export`, mas cujo efeito de bloqueio se aplica
durante toda a ingestão/promoção — com duas responsabilidades:

1. `reconcile_pm_names(db, payload=...)`: para cada nome de PM distinto no
   export, verifica se corresponde a exatamente um `Person` conhecido; se
   não (zero ou mais do que uma correspondência), regista um
   `PersonReconciliationItem` (`status='pending'`) — nunca cria nem liga
   uma `Person` sozinho. Idempotente por nome normalizado.
2. `resolve_person_reconciliation(...)`: a única forma de sair de
   `pending` — `link_existing` (liga a uma `Person` já existente),
   `create_new` (cria uma `Person` nova, **sempre `is_active=False` e sem
   `User`** — nunca dá login automaticamente), ou `ignore` (decisão
   explícita de não associar nenhuma pessoa a este nome).

`app/migration/staging.py` usa `classify_pm_name` (a mesma função usada
pela reconciliação) em três pontos, para nunca haver duas lógicas de
decisão divergentes sobre o que conta como "PM resolvido":

- `ingest_export`: se um registo tem PM presente mas não resolvido, fica
  `status='conflict'`, `conflict_reason='pm_unresolved'` — mesmo que a
  parte de identidade do projeto (nome, sem duplicados) esteja
  perfeitamente limpa. A resolução do projeto (`create_new`/
  `update_existing`) fica já calculada e guardada, para não se perder
  quando o PM for resolvido.
- `resolve_conflict`: ganhou a ação `proceed_without_pm` (só válida para
  `conflict_reason='pm_unresolved'`) — decisão humana explícita de avançar
  sem PM. Quando um conflito de NOME de projeto é resolvido
  (`create_new`/`link_existing`) e o registo tinha também um PM por
  resolver, o registo não salta para `ready_to_promote`: volta a ficar
  `conflict`/`pm_unresolved`, porque o problema de PM nunca tinha sido
  endereçado (só o de nome). Ambos os caminhos passam pelo mesmo
  `_finalize_status_given_pm`, para nunca divergirem.
- `promote_staging_record`: verifica **outra vez**, já na promoção, se o
  PM está resolvido ou explicitamente dispensado — mesmo que o registo
  tenha chegado a `ready_to_promote` por alguma via que não passasse pelas
  barreiras normais (testado explicitamente forçando o estado
  diretamente). Esta é a garantia final e não contornável de "nunca
  promover silenciosamente um projeto com PM conhecido mas não resolvido".
- `retry_pm_resolution`: reclassifica um registo bloqueado por
  `pm_unresolved` depois de a reconciliação resolver o nome em causa —
  desbloqueia sem repetir a ingestão.

**Porquê:** cumpre os quatro requisitos pedidos diretamente — preservar
todos os PMs históricos como `Person` já era uma propriedade do modelo
(D-003), aqui reforçada ao nunca apagar/ignorar um `Person` existente;
`User` só é criado por decisão humana separada (a reconciliação nunca cria
um); nomes desconhecidos/ambíguos vão sempre para a fila
`person_reconciliation_items`; e a barreira em `promote_staging_record` é
estrutural, não contornável por um caminho alternativo dentro do código.
Testado em `tests/test_people_reconciliation.py` (16 testes) e no ajuste
correspondente em `tests/test_staging_persistence.py`.

**Âmbito conhecido:** tal como a deteção de duplicados de projeto (D-017),
`reconcile_pm_names` só vê o `payload` que lhe é passado — não deteta
proativamente nomes de PM pendentes de lotes anteriores ainda por
reconciliar; isso já é coberto, na prática, porque `classify_pm_name`
consulta sempre `person_reconciliation_items` para decisões já tomadas
(`ignored`/resolvidas), e um item `pending` de um lote anterior continua
`pending` e continua a bloquear qualquer registo com esse nome, em
qualquer lote.

## Âmbito deliberadamente deixado de fora da Fase 0

- Métodos de ficheiros (SharePoint/OneDrive) na interface do `GraphAdapter`
  — só existem hoje `get_availability`/`create_draft_email`/`send_mail`/
  `create_event`. Operações de documentos entram quando a Fase da biblioteca
  documental (ver `docs/PLAN.md`) for trabalhada.
- Migração dos 295 projetos reais — só a mecânica (ingestão, staging, IDs
  externos, conflitos, promoção explícita, rollback, checksum) está
  implementada e testada com dados sintéticos.
- Deteção de duplicados entre lotes de importação diferentes ainda não
  promovidos (ver D-017, âmbito conhecido).
- Regra de base de dados (trigger/permissão) que impeça UPDATE/DELETE em
  `project_history` — continua aplicada só por convenção de código (D-006).

# Fase 1 — Autenticação real, CRUD, reconciliação por API, frontend

Nenhuma destas decisões liga uma integração externa real — Graph, ClickUp,
Financial e Claude continuam mock/fallback (D-009 a D-011); os 295
projetos reais continuam por migrar (D-005/D-017).

## D-024 — Validação real de token Entra ID, dupla barreira contra o modo mock

**Decisão:** `app/security/entra_auth.py` valida tokens OIDC do Microsoft
Entra ID (assinatura RS256, `iss`, `aud`, `exp`/`iat`, claims obrigatórias)
com duas implementações atrás da mesma interface:

- `RealEntraTokenValidator`: busca o JWKS do tenant real via rede
  (`PyJWKClient`, com cache), issuer/audience derivados de
  `ENTRA_TENANT_ID`/`ENTRA_CLIENT_ID` (ou explícitos via
  `ENTRA_ISSUER`/`ENTRA_AUDIENCE`/`ENTRA_JWKS_URL`).
- `MockEntraTokenValidator`: valida contra uma chave PÚBLICA lida de
  `ENTRA_MOCK_PUBLIC_KEY_FILE`, sem qualquer chamada de rede. *(Fase 2, M13:
  antes usava um par RSA fixo embutido no código da aplicação — um repositório
  público com uma chave privada que permitia forjar tokens em modo mock. A
  chave saiu do código: a suite gera um par efémero em `tests/entra_mock.py`
  e sem ficheiro o validador rejeita tudo. A chave antiga continua no
  histórico do Git, por isso nunca deve ser usada.)*

`Settings.entra_validation_mode` (`'real'` por omissão) escolhe qual —
`app/security/entra_auth.py:get_token_validator` é o único ponto que
decide isto, nunca instanciado diretamente fora daí.

`get_current_user` (app/security/current_user.py) liga o `oid` do token a
`User.entra_object_id`; se ainda não houver ligação, tenta uma ligação
"just-in-time" por email — só para um `User` já existente, ativo, sem
`entra_object_id`, e só se exatamente um corresponder (nunca cria um
`User` novo a partir de um token; provisionamento continua um passo
administrativo separado). Ambíguo ou inexistente → 401 genérico (nunca
revela ao chamador HTTP qual validação específica falhou — assinatura,
issuer, audience, ou validade — só ao log do servidor).

**Porquê a dupla barreira ser necessária:** `ENTRA_VALIDATION_MODE=mock`
nunca pode ser alcançável em staging/produção, senão qualquer token
assinado com a chave de teste (pública neste repositório) autenticaria
como qualquer utilizador. `Settings._enforce_hardening_in_non_local_envs`
(D-020) foi estendida para também exigir `ENTRA_VALIDATION_MODE='real'`
nesses ambientes — a aplicação recusa-se a arrancar caso contrário.
Testado em `tests/test_config_hardening.py` (bloqueio de arranque) e
`tests/test_auth_entra.py` (12 testes: token válido, ligação por email,
segunda autenticação já ligada por `entra_object_id`, assinatura inválida,
token malformado, `Authorization` em falta, token expirado, audience
errada, issuer errado, utilizador sem papel, email/object_id
desconhecidos, e X-Dev-User-Email nunca é sequer lido quando
`AUTH_ENABLED=true`).

## D-025 — CRUD de projetos: permissões e histórico só na camada de serviço

**Decisão:** `app/services/projects.py` é o único sítio que escreve num
`Project` a partir da API (`app/api/routes_projects.py`). `update_project`
verifica `can_edit_project` (D-008) antes de tocar em qualquer campo, e usa
`model_dump(exclude_unset=True)` para só considerar campos explicitamente
presentes no pedido — um campo omitido nunca é tocado, um campo presente
com `null` limpa-o explicitamente. Cada campo efetivamente alterado gera
uma entrada de `project_history` (`source='ui'`,
`changed_by_person_id=<pessoa do utilizador autenticado>`) através do
mesmo `record_project_change` já usado pela migração (D-005) — nunca uma
escrita silenciosa, e um valor igual ao anterior não gera entrada (mesma
regra que corrige C-08 desde a Fase 0).

`GET /api/projects` e `GET /api/projects/{id}` filtram por
`can_view_project`/`visible_projects_query` — um PM sem `project.view_all`
só vê os seus próprios projetos, nunca recebe uma lista completa filtrada
no cliente. Não existe nenhum endpoint que escreva em `project_history`
diretamente — só leitura (`GET /api/projects/{id}/history`).

`clickup_status_mirror` fica deliberadamente fora de `ProjectUpdate` — é
espelho só-de-leitura do ClickUp (fonte de verdade externa), nunca editado
pela UI desta plataforma.

Testado em `tests/test_project_api.py`: PM só edita o seu próprio projeto
(403 no outro), Chefe de Operações edita qualquer um, Comercial só lê
(403 em qualquer PATCH), histórico criado por cada campo alterado, nenhuma
entrada gerada quando o valor não muda, pedido não autenticado rejeitado.

## D-026 — Endpoints de migração: consulta e resolução, nunca ingestão

**Decisão:** `app/api/routes_migration.py` expõe leitura
(`import-batches`, `staging-records`, `reconciliation-items`) e as ações
de resolução já existentes em `app/migration/staging.py`/
`people_reconciliation.py` (`resolve-conflict`, `promote`, `rollback`,
`retry-pm-resolution`, `reconciliation-items/{id}/resolve`) — mas
**nenhum endpoint para `ingest_export`**. Duas novas permissões:
`migration.view` e `migration.resolve`, concedidas a Administrador e
Chefe de Operações (a recomendação por omissão da pergunta aberta nº 17).

**Porquê não expor ingestão via API:** a ingestão de um export real é uma
operação controlada e pouco frequente (por lote, não por pedido HTTP
casual), e expor um endpoint para ela convidaria a experimentar com dados
reais antes de tempo — contrariando a regra explícita desta fase ("não
migrar ainda os 295 projetos reais"). Quando a fase de migração real
chegar (Fase 2 no roadmap desta altura, renumerada para Fase 4 em
docs/PLAN.md — ver D-037), a ingestão real continua a ser um
comando/script operado deliberadamente (`app/cli/ingest_staging.py`),
não um botão da UI.

Testado em `tests/test_migration_api.py`: bloqueio de promoção com
registo em conflito (incluindo `pm_unresolved`), resolução de PM
desconhecido via API seguida de promoção bem-sucedida,
`proceed_without_pm` via API, e que um PM sem `migration.view` não
consegue ver nem resolver nada de migração.

## D-027 — Frontend Fase 1: login (mecanismo de dev), lista, detalhe, reconciliação

**Decisão:** primeira interface web funcional — `Login` (guarda o email de
desenvolvimento em `localStorage`, nunca um token — ver nota abaixo),
`ProjectsList` (filtros por PM/estado/pesquisa), `ProjectDetail` (edição
dos campos permitidos + histórico ao lado), `ReconciliationQueue` (liga/
cria/ignora um nome de PM pendente). `react-router-dom` para a navegação;
`RequireAuth` redireciona para `/login` sem um email de dev guardado.

**Login com Entra ID real não foi ligado ao frontend nesta fase** — exigia
MSAL.js e valores reais de app registration (tenant ID, client ID) que
este repositório não tem (ver `docs/OPEN_QUESTIONS.md`, pergunta 1); o
ecrã de login diz isto explicitamente ao utilizador, em vez de fingir uma
opção que não funciona. O backend já valida tokens reais (D-024) — falta
só a configuração do tenant para o MSAL.js ter com quem falar.

Validado manualmente ponta-a-ponta (backend + frontend a correr
localmente): login, listagem com filtros, edição de um projeto com
histórico a aparecer imediatamente com autor/fonte corretos, fila de
reconciliação vazia a renderizar sem erros, logout a limpar a sessão.

## Âmbito deliberadamente deixado de fora da Fase 1

- Endpoints de workflow (`project_stage_progress`/`project_subtask_progress`)
  — só os campos de identidade do `Project` são editáveis via API nesta
  fase; progresso de checklist fica para quando o workflow (fases/etapas)
  ganhar a sua própria UI.
- Ingestão real de projetos via API (D-026, decisão deliberada).
- Testes de UI automatizados (Playwright/Cypress) — validação desta fase
  e da revisão de hardening seguinte (D-028 a D-031) foi manual, via
  navegador, documentada acima e abaixo.

> As duas lacunas identificadas nesta lista na versão anterior deste
> documento — "restrição de campos por perfil" e "autenticação real
> ponta-a-ponta (MSAL.js)" — foram fechadas pela revisão de hardening a
> seguir (D-028 e D-031, respetivamente). O tenant Microsoft 365 real
> continua por confirmar (pergunta bloqueante nº 1) — D-031 deixa o login
> real MSAL implementado e configurável, mas sem um `VITE_ENTRA_CLIENT_ID`/
> `VITE_ENTRA_TENANT_ID`/`VITE_ENTRA_API_SCOPE` reais para lhe dar
> credenciais, o botão fica visivelmente desativado.

## Revisão de hardening da Fase 1 (antes de iniciar a Fase 2)

As decisões D-028 a D-031 documentam a revisão de hardening pedida
explicitamente antes de avançar para a Fase 2 (a partir do commit
`401ebf6`) — nenhuma liga qualquer integração real (Entra ID, Graph,
ClickUp, Financial e Claude continuam todos em modo mock/fallback) nem
migra qualquer um dos 295 projetos reais.

## D-028 — Permissões de edição de projeto: lista explícita de campos por perfil, aplicada no servidor

**Decisão:** `project.edit_all` (Chefe de Operações/Administrador) continua
a poder alterar qualquer campo de `ProjectUpdate`. Quem só tem
`project.edit_own_progress` (PM, no seu próprio projeto) fica limitado a
uma lista explícita — `PM_EDITABLE_PROJECT_FIELDS` em
`app/security/project_fields.py` (`lat`, `lon`, `power_kwp`, `power_raw`,
`start_date`, `role`, `equipment_notes`, `injection_notes`, `om_notes`,
`commercial_assumptions`, `upac_connection_date_raw`, `award_year_raw`,
`notes`) — nunca pode tocar em `name`, `client_name`, `client_contact`,
`client_email`, `address`, `pm_person_id`, `is_active`,
`upac_registration` ou `m2m_card` (`ADMIN_ONLY_PROJECT_FIELDS`, a mesma
lista documentada por oposição, para nunca haver um campo "esquecido" no
meio).

**Desenho deliberado — allowlist, não denylist:** `PM_EDITABLE_PROJECT_FIELDS`
é a lista que importa; `ADMIN_ONLY_PROJECT_FIELDS` existe só para um teste
confirmar que as duas juntas cobrem exatamente `ProjectUpdate.model_fields`
(nenhum campo esquecido de um lado ou do outro). Um campo novo adicionado
a `ProjectUpdate` no futuro e esquecido nesta lista fica automaticamente
só para quem tem `project.edit_all` — nunca editável por omissão.

**Aplicado inteiramente no servidor**, independentemente do frontend:
`update_project()` (`app/services/projects.py`) calcula
`disallowed_fields = alterações pedidas − PM_EDITABLE_PROJECT_FIELDS`
depois de confirmar que o ator pode editar o projeto mas antes de
escrever qualquer campo — um pedido com um único campo fora da lista é
rejeitado por inteiro (nenhum efeito secundário parcial), com a mensagem
a nomear os campos recusados.

**Testes (`tests/test_project_field_permissions.py`, 12 casos):**
disjunção e cobertura total das duas listas contra `ProjectUpdate`; PM
edita um campo permitido (200); PM tenta cada campo administrativo
individualmente (403, parametrizado); PM tenta reatribuir `pm_person_id`
(403); pedido misto (um campo permitido + um proibido) rejeitado por
inteiro, confirmado sem qualquer alteração na BD nem entrada de
histórico; Chefe de Operações edita campos administrativos (200); PM
tenta editar um projeto que não é seu, mesmo só com campos permitidos
(403).

## D-029 — Reforço da autenticação Entra ID: `oid` obrigatório, tenant/scp/`nbf` validados, JIT linking configurável e auditado, validador cacheado

**Decisão:**

- **`oid` obrigatório, nunca `sub` como identidade persistente** — um
  token sem `oid` (ou com `oid` vazio) é sempre recusado; `sub` deixou de
  ser sequer consultado para identidade (`REQUIRED_CLAIMS` inclui `oid`).
- **Tenant, issuer, audience, assinatura, expiração e `nbf`** — issuer/
  audience/assinatura/`exp` já eram validados desde D-024; `nbf`, quando
  presente, é validado pelo comportamento por omissão do PyJWT (nunca
  desativado); `tid` é comparado a `ENTRA_TENANT_ID` quando este está
  configurado (sem tenant configurado, `tid` não é verificado —
  comportamento existente, preservado deliberadamente).
- **Só tokens delegados** — `_validate_delegated_token` exige a claim
  `scp` não vazia; um token só com `roles` (aplicação, não delegado) é
  recusado. `ENTRA_REQUIRED_SCOPE`, quando configurado, tem de aparecer
  literalmente em `scp`.
- **JIT linking por email configurável, desligado por omissão fora de
  local/test** — `Settings.entra_jit_link_by_email` (`bool | None`);
  `resolved_entra_jit_link_by_email()` devolve o valor explícito se
  definido, senão `True` em local/test e `False` em staging/produção. Uma
  ligação automática bem-sucedida grava sempre uma entrada em
  `AuthAuditLog` (evento `jit_link_by_email`, com o `oid` de origem).
- **Validador e cliente JWKS cacheados no processo** —
  `get_token_validator` passou a devolver uma instância partilhada via
  `functools.lru_cache` (chave: issuer/audience/jwks_url/tenant_id/
  required_scope), tanto para o validador real (que usa `PyJWKClient`,
  cujo cache HTTP das chaves passa a ser reaproveitado entre pedidos) como
  para o mock — nunca um `PyJWKClient` novo por pedido.

**Nova tabela `auth_audit_log`** (`AuthAuditLog`, append-only, sem
`updated_at`) — migração `67150240f450`.

**Testes (`tests/test_auth_entra_hardening.py`, 15 casos):** token sem
`oid` (com/sem `sub`) recusado; `nbf` no futuro recusado, no passado
aceite; token sem `scp` recusado como token de aplicação; âmbito
configurado a corresponder aceite, a não corresponder recusado; tenant
errado recusado quando configurado, correto aceite, sem verificação
quando não configurado; ligação JIT grava auditoria; JIT desligado
recusa um utilizador por ligar e não altera `entra_object_id`; JIT
desligado por omissão em staging (e ligado por omissão em local),
substituível explicitamente; validador é a mesma instância para
configurações equivalentes, instância diferente para `required_scope`
diferente.

## D-030 — Migração: `target_project_id` validado contra os candidatos detetados, ligação a projeto arbitrário exige permissão + nota

**Decisão:** `resolve_conflict(..., action="link_existing")` passou a
validar `target_project_id` contra `resolve_candidate_project_ids()` — o
conjunto de projetos que o sistema detetou automaticamente como
candidatos para este registo (por nome, na ingestão). Ligar a um projeto
fora desse conjunto exige `allow_target_outside_candidates=True` **e**
uma nota não vazia; sem as duas coisas, `resolve_conflict` recusa com
`ValueError`, mesmo chamado diretamente sem passar pela API (defesa em
profundidade deliberada — a decisão de permitir isto é da API, mas o
valor por omissão do serviço continua a recusar).

A API (`POST /api/migration/staging-records/{id}/resolve-conflict`)
verifica isto antes de chamar o serviço: se o alvo estiver fora dos
candidatos, exige a nova permissão `migration.link_arbitrary_project`
(403 sem ela — só concedida ao Administrador por omissão, não ao Chefe de
Operações) e uma nota não vazia (400 sem ela) antes de passar
`allow_target_outside_candidates=True` ao serviço.

**Bug encontrado e corrigido durante a implementação:** um candidato
detetado dentro do mesmo lote de importação (duplicado por nome, D-017)
fica registado como `"batch:<id_externo>"` até o registo irmão ser
promovido — só nesse momento é que existe um `Project` real para essa
referência. Uma primeira versão desta validação filtrava esses
candidatos "batch:" fora do conjunto válido em vez de os resolver,
partindo silenciosamente o fluxo legítimo já testado em
`test_resolve_conflict_then_promote_links_to_target_project`. Corrigido
com `resolve_candidate_project_ids()` — usada tanto pelo serviço como
pela API, para nunca haver duas lógicas divergentes sobre o que conta
como candidato válido — que traduz `"batch:<id>"` para o `Project` real
via `ProjectExternalId`, quando este já existe.

**Testes (`tests/test_migration_target_validation.py`, 7 casos, mais o
teste de regressão já existente em `test_staging_persistence.py`):**
alvo fora dos candidatos recusado por omissão; aceite com
`allow_target_outside_candidates=True` + nota; nota vazia continua
recusada mesmo com a flag; um candidato "batch:" já promovido resolve
corretamente e não exige a permissão especial; Chefe de Operações sem a
permissão recebe 403 pela API; Administrador com a permissão mas sem nota
recebe 400; Administrador com permissão + nota liga com sucesso, promove,
e a reversão (`rollback_promotion`) continua a funcionar normalmente —
ação sempre auditada e reversível, tal como pedido.

## D-031 — Login real MSAL no frontend (Authorization Code + PKCE), configurável, login de desenvolvimento claramente separado

**Decisão:** `frontend/src/auth/msal.ts` usa `@azure/msal-browser`
diretamente (`PublicClientApplication`) — sem `@azure/msal-react`, para
manter a mesma forma de módulo singleton já usada em `api/client.ts`, sem
introduzir Context/Provider só para isto. O MSAL browser só suporta
Authorization Code + PKCE para SPAs desde a v2 — não há "implicit flow"
para desativar, é sempre PKCE.

- **Nunca o ID token como autorização** — `acquireTokenSilent`/
  `loginRedirect` pedem sempre um âmbito dedicado à API
  (`VITE_ENTRA_API_SCOPE`, ex. `api://<client-id-da-api>/access_as_user`);
  só `result.accessToken` sai deste módulo, nunca `result.idToken`.
- **`Authorization: Bearer <token>` em todos os pedidos** —
  `api/client.ts:request()` decide por sessão (nunca por pedido): havendo
  uma conta MSAL ativa, todo o pedido leva o Bearer token; senão, cai
  para `X-Dev-User-Email` se houver um utilizador de desenvolvimento —
  os dois nunca são enviados ao mesmo tempo, tal como o backend só aceita
  um dos dois caminhos por `AUTH_ENABLED` (nunca ambos).
- **Renovação silenciosa** — cada pedido chama `acquireTokenSilent`
  (dentro de `getApiAccessToken()`), que o MSAL já resolve com o token em
  cache ou renovado silenciosamente sem qualquer interação visível;
  só levanta `SessionExpiredError` quando o MSAL confirma
  `InteractionRequiredAuthError` (refresh token expirado/revogado, MFA
  adicional exigido).
- **Logout e sessão expirada** — `logoutCurrentSession()` chama
  `logoutRedirect()` para uma sessão MSAL real (ou só limpa o
  `localStorage` para uma sessão de desenvolvimento); um `401` do backend
  numa sessão MSAL, ou uma `SessionExpiredError` do MSAL, redirecionam
  sempre para `/login?sessionExpired=1` em vez de repetir o pedido às
  cegas ou deixar a app num estado inconsistente.
- **Login de desenvolvimento claramente separado** —
  `devLoginEnabled` (`src/auth/msal.ts`) fica ligado por omissão em
  `vite dev`/testes (`import.meta.env.DEV`) e desligado por omissão num
  build de produção, substituível só por `VITE_ENABLE_DEV_LOGIN`
  explícito; o ecrã de login (`src/pages/Login.tsx`) só renderiza essa
  secção quando `devLoginEnabled` é true, sempre visualmente separada
  (aviso "Apenas desenvolvimento/testes", nunca disponível em
  staging/produção — mesma regra que o backend já aplicava do lado do
  servidor).

**Sem tenant/app registration reais** (pergunta bloqueante nº 1 — por
resolver), `VITE_ENTRA_CLIENT_ID`/`VITE_ENTRA_TENANT_ID`/
`VITE_ENTRA_API_SCOPE` ficam vazios por omissão; `isEntraConfigured` fica
`false` e o botão "Entrar com Microsoft" aparece desativado com uma
explicação — nunca inventa credenciais nem finge uma sessão real.

**Dependência nova:** `@azure/msal-browser` (`^5.21.0`).

**Vulnerabilidades npm revistas, não corrigidas nesta revisão:**
`npm audit` reporta 4 vulnerabilidades (3 moderadas, 1 alta) em `vite`
(via `esbuild`, servidor de desenvolvimento) e `react-router-dom`
(open-redirect via `\` em `<Link>`/`useNavigate`) — nenhuma tem correção
dentro do intervalo semver já instalado (`npm outdated` confirma "Wanted"
= "Current" para ambos); a única correção disponível é um salto de versão
maior (`vite` 5→8, `react-router-dom` 6→7), uma alteração desnecessária e
potencialmente disruptiva para uma revisão de hardening focada noutra
coisa. Registado como risco pendente (ver `docs/OPEN_QUESTIONS.md`) em
vez de forçado com `npm audit fix --force`.

**Atualizado por D-048:** a vulnerabilidade **alta** do `vite` tem, afinal,
correção sem salto de major — `vite@6.4.3` (não precisa de ir a 8) resolve
GHSA-fx2h-pf6j-xcff mantendo compatibilidade total com o resto do
frontend. Aplicado na integração dos dois PRs (`mvp-ready`) — ver D-048.
A de `react-router-dom` (moderada) continua sem correção fora de um
major e foi mantida como risco aceite.

**Validado manualmente ponta-a-ponta** (backend + frontend a correr
localmente, sem tenant Entra real): ecrã de login sem erros de consola
com a configuração MSAL vazia (placeholder), botão "Entrar com Microsoft"
visivelmente desativado com a explicação, secção de desenvolvimento
separada por um divisor visual; login de desenvolvimento continua
funcional ponta-a-ponta (entrar, `NavBar` a mostrar a sessão, listagem de
projetos a carregar, logout a limpar a sessão e devolver a `/login`).

## D-032 — Validação de configuração obrigatória, completa, em staging/produção

**Decisão:** `Settings._enforce_hardening_in_non_local_envs` (D-020,
`app/config.py`) passa a exigir, além das quatro condições já existentes
(`AUTH_ENABLED=true`, `SECRET_KEY` real e não vazio, `DATABASE_URL`
PostgreSQL, `ENTRA_VALIDATION_MODE=real`):

- `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` e `ENTRA_REQUIRED_SCOPE`
  preenchidos — sem eles não há tenant/scope real a validar, e
  `resolved_entra_issuer()`/`resolved_entra_jwks_url()` apontariam para um
  URL Entra ID sintaticamente válido mas apontado a um tenant vazio
  (`.../v2.0`), um erro silencioso só visível ao primeiro pedido real.
- `CORS_ALLOWED_ORIGINS` não vazio — em staging/produção, vazio significa
  "nenhuma origem aceite" (`resolved_cors_origins`), que quase certamente
  não é a intenção de quem está a configurar; falha já no arranque em vez
  de deixar a API inacessível a qualquer frontend sem explicação.
- Se algum de `ENTRA_ISSUER`/`ENTRA_JWKS_URL`/`ENTRA_AUDIENCE` for
  definido explicitamente, os três têm de estar — um override parcial
  deixaria os campos não definidos a cair para o valor derivado de
  `ENTRA_TENANT_ID`/`ENTRA_CLIENT_ID`, uma mistura inesperada entre um
  valor manual e um valor derivado que nunca foi pedida como
  funcionalidade e é fácil de configurar por engano.

Todos os problemas continuam a ser reportados de uma vez na mesma mensagem
(comportamento já existente desde D-020), nunca só o primeiro — poupa
ciclos de tentativa-erro em staging.

**Porquê agora:** parte do fecho técnico da Fase 1 antes da preparação de
staging/produção — a validação anterior já impedia as combinações mais
óbvias, mas deixava passar uma configuração "tecnicamente válida" (auth
ligado, Postgres, modo real) que na prática nunca conseguiria autenticar
ninguém (tenant/scope em falta) ou nunca seria alcançável por um frontend
real (CORS vazio).

**Testado em** `tests/test_config_hardening.py` — um teste por condição
nova (staging e produção), mais o override parcial de
issuer/jwks/audience (com e sem os três presentes) e a mensagem agregada
com todos os problemas em simultâneo. `local`/`test` continuam nunca
bloqueados (mesmos testes de sempre, sem alteração).

**Sem impacto em `local`/`test`:** estas variáveis continuam opcionais
nesses ambientes — a Fase 1 já funciona sem tenant real via o mecanismo de
desenvolvimento (D-012); só passam a ser exigidas quando `APP_ENV` é
`staging`/`production`.

## D-033 — Login de desenvolvimento nunca sobrevive num build de produção, mesmo com `localStorage` antigo

**Decisão:** `src/pages/Login.tsx` já só renderizava a secção de login de
desenvolvimento quando `devLoginEnabled` (D-031); mas `src/api/client.ts`
continuava a ler/escrever `localStorage` incondicionalmente
(`getDevUser`/`setDevUser`/`hasActiveSession`/`request()`), pelo que um
valor gravado numa sessão de desenvolvimento anterior (ou escrito
manualmente por alguém a inspecionar o browser) continuava a ser enviado
como `X-Dev-User-Email` mesmo num build com `devLoginEnabled=false`.
Corrigido:

- `getDevUser()`/`setDevUser()` devolvem/ignoram sempre que
  `devLoginEnabled` é `false` — nunca tocam em `localStorage` nesse caso;
  `clearDevUser()` continua incondicional (limpar é sempre seguro).
- Ao carregar o módulo com `devLoginEnabled=false`, qualquer valor antigo
  já em `localStorage` é limpo imediatamente — nunca fica só "invisível
  para a leitura seguinte", é removido.
- `hasActiveSession()`/`getSessionDisplayName()`/`request()` já usavam
  `getDevUser()`, por isso herdam o bloqueio sem alteração adicional.

**Testado em** `frontend/src/api/client.dev-login.test.ts` (Vitest, novo —
o frontend não tinha nenhum framework de testes automatizados até agora,
só validação manual ponta-a-ponta e `tsc --noEmit`/`vite build`): grava e
lê corretamente com `devLoginEnabled=true`; nunca grava nem lê com
`devLoginEnabled=false`; um valor antigo em `localStorage` é limpo ao
carregar o módulo; um pedido HTTP nunca leva `X-Dev-User-Email` mesmo com
`localStorage` manipulado depois de o módulo já estar carregado. CI
(`frontend` job) passa a correr `npm run test` antes de `npm run build`.

**Dependências novas (dev):** `vitest@^3.2.7`, `jsdom` — só para testes,
sem impacto no bundle de produção (`vite build` não os inclui). Fixado em
`3.2.7` (não `^2`, a versão inicialmente instalada) especificamente porque
`npm audit` reportou uma vulnerabilidade **crítica** no servidor de UI do
Vitest (`GHSA-5xrq-8626-4rwp`, corrigida em `vitest@3.2.6`) — nunca
aceitável deixar por corrigir só porque é uma dependência de
desenvolvimento. Uma vulnerabilidade moderada remanescente em
`@vitest/mocker` (`GHSA-82fw-gwwq-j7x9`) só se resolve com `vitest@5`
(exige `vite@6+`, fora do âmbito desta revisão) — registada em
`docs/OPEN_QUESTIONS.md` junto das outras atualizações major já adiadas
(`vite`, `react-router-dom`).

## D-034 — Provisionamento administrativo de `User.entra_object_id`: comando controlado, nunca um endpoint HTTP

**Decisão:** `app/cli/provision_entra_user.py` — comando de linha de
comandos (`python -m app.cli.provision_entra_user`), corrido manualmente
por alguém com acesso direto ao servidor/base de dados de
staging/produção, nunca um endpoint da API. Liga `User.entra_object_id` a
um `User` já existente e ativo — este é o mecanismo real de
provisionamento dos 5 utilizadores em staging/produção, onde o JIT linking
por email fica desligado por omissão (`resolved_entra_jit_link_by_email`,
D-029).

**Regras, sempre no núcleo `link_user_to_entra_object_id`** (nunca só no
`main()` da CLI, para que os testes exerçam exatamente a mesma lógica):

- **Nunca cria um `User` novo** — só liga a um já existente e ativo; email
  desconhecido ou inativo é sempre erro.
- **Nunca reatribui** — um `User` já ligado a qualquer `entra_object_id`
  (mesmo repetir o mesmo valor) é sempre erro; desligar fica fora do
  âmbito deste comando, de propósito (mantém-no pequeno e sem
  ambiguidade).
- **Nunca reutiliza um `entra_object_id` em dois utilizadores** —
  verificação explícita (mensagem compreensível) mais a restrição UNIQUE
  já existente em `User.entra_object_id` na base de dados como barreira
  final, independente da aplicação.
- **Sempre auditado** — uma entrada `AuthAuditLog` (evento
  `admin_provision_link`) com o email do utilizador, o `entra_object_id`, e
  `actor_label` (quem executou, obrigatório — sem isto o comando recusa-se
  a correr).
- **`--confirm` obrigatório para escrever** — sem essa flag, a CLI só
  mostra o que faria (dry-run), proteção simples contra execução
  acidental.

**Porquê um comando, não um endpoint:** até 5 utilizadores (D-003) é uma
operação rara — um endpoint novo seria uma superfície de API permanente
para uma ação administrativa esporádica, e manteria `get_current_user`
livre de qualquer lógica de "criar/ligar identidade" (separação já
deliberada — ver docstring de `app/security/current_user.py`). Satisfaz o
requisito "permissão administrativa OU comando administrativo controlado"
pela segunda via: quem consegue correr este comando já precisa de acesso
direto ao servidor/base de dados, um controlo de acesso independente do
`admin.manage_users` da aplicação.

**JIT linking continua desligado em produção por omissão** (D-029, sem
alteração aqui) — este comando é o caminho normal; o JIT por email
continua disponível só como conveniência de local/test, ou se alguém
definir `ENTRA_JIT_LINK_BY_EMAIL=true` explicitamente em staging/produção
(decisão de negócio explícita, não a omissão).

**Testado em** `tests/test_provision_entra_user.py` (12 testes): ligação
bem-sucedida, entrada de auditoria correta, case-insensitive no email,
email desconhecido/inativo rejeitados, nunca cria `User`, reatribuição
rejeitada, `entra_object_id` duplicado rejeitado (com e sem a verificação
explícita — o teste da restrição UNIQUE da base de dados confirma a
barreira final independente da aplicação), argumentos vazios rejeitados.

## D-035 — Allowlist de campos PM revista: campos com impacto comercial ficam administrativos até decisão de negócio

**Decisão:** `app/security/project_fields.py` (D-028) tinha classificado
`lat`, `lon`, `power_kwp`, `power_raw`, `start_date`,
`commercial_assumptions`, `upac_connection_date_raw` e `award_year_raw`
como PM-editáveis (`project.edit_own_progress`) — uma omissão técnica
razoável na Fase 1, mas nunca confirmada como decisão de negócio. Revisto
nesta preparação para staging/produção: estes oito campos passam a
`ADMIN_ONLY_PROJECT_FIELDS` (só `project.edit_all` os edita). Ficam
PM-editáveis só `role`, `equipment_notes`, `injection_notes`, `om_notes` e
`notes` — texto de acompanhamento operacional, sem valor comercial nem
usado por outra integração.

**Porquê:** potência e coordenadas afetam o dimensionamento e a
localização real reportada da instalação; `commercial_assumptions` é, pelo
nome, um pressuposto comercial; as datas legadas (`start_date`,
`upac_connection_date_raw`, `award_year_raw`) podem ter valor contratual.
Nenhum destes teve uma resposta explícita de "um PM pode corrigir isto no
seu próprio projeto sem aprovação?" — seguindo a regra geral desta revisão
("sem confirmação de negócio, usar a opção mais restritiva"), ficam
administrativos até essa confirmação existir. Registado como pergunta em
aberto — `docs/OPEN_QUESTIONS.md`, pergunta 5-B.

**Impacto operacional conhecido, aceite deliberadamente:** uma correção
legítima destes campos por um PM (ex.: coordenadas erradas vindas da
migração) passa a exigir sempre um Chefe de Operações/Administrador —
possível atrito se a resposta de negócio acabar por ser "sim, o PM pode
editar X". Prefere-se este atrito a um PM poder alterar, sem aprovação,
um valor com peso comercial/contratual antes de existir uma decisão.

**Testado em** `tests/test_project_field_permissions.py` — teste novo
confirma explicitamente que os oito campos ficam em
`ADMIN_ONLY_PROJECT_FIELDS` e que um PM recebe 403 ao tentar alterar
`power_kwp` no seu próprio projeto; os testes existentes (disjunção,
cobertura total de `ProjectUpdate`, `notes` continua PM-editável)
continuam a passar sem alteração.

## D-036 — Repetir a promoção depois de um rollback: nunca um segundo projeto

**Problema encontrado:** `rollback_promotion` (D-017) desativa o projeto
(caso `create_new`) ou restaura os valores anteriores (caso
`update_existing`/`link_existing`), e deixa o registo de staging em
`pending_review`. Nenhuma função existente devolvia esse registo a
`ready_to_promote` — `promote_staging_record` exige exatamente esse
estado, `resolve_conflict` exige `conflict`. Pior: mesmo que alguém forçasse
manualmente `status='ready_to_promote'` num registo `resolved_action=
'create_new'` já revertido, promover outra vez criaria um **segundo**
`Project` com o mesmo `external_id` — violando a restrição UNIQUE
`(source_system, external_id)` de `ProjectExternalId` já a meio da
transação, ou pior, duplicando o projeto se a violação não fosse
apanhada a tempo. Isto é exatamente o cenário "promover → algo está
errado → reverter → corrigir → promover outra vez" que uma migração real
dos 295 projetos vai precisar.

**Decisão:** `app/migration/staging.py:retry_promotion_after_rollback` —
passo explícito e obrigatório entre um rollback e uma nova promoção (nunca
automático, tal como `resolve_conflict`/`promote_staging_record` já eram
dois passos distintos):

- Só aceita um registo `pending_review` com `reverted_at` preenchido
  (ou seja, que passou mesmo por `rollback_promotion`) — rejeita qualquer
  outro estado, incluindo um registo nunca promovido.
- Se `resolved_action` era `'create_new'`, reescreve para
  `'update_existing'` apontado ao `promoted_project_id` já existente —
  **nunca volta a passar por `create_new`**, eliminando a via de
  duplicação. Para `'update_existing'`/`'link_existing'`, o alvo já
  estava certo, sem alteração.
- Reativa o projeto (`is_active=True`) se necessário, com uma entrada de
  `project_history` própria (fonte nova `migration_retry`, distinta de
  `migration_rollback` — nunca esconde que uma reativação aconteceu numa
  entrada que parece um rollback).
- Reaplica a mesma verificação de PM (`_finalize_status_given_pm`) das
  outras etapas — nunca duas lógicas divergentes sobre quando promover.

Endpoint novo, mesma permissão (`migration.resolve`):
`POST /api/migration/staging-records/{id}/retry-promotion`.

**Testado em** `tests/test_staging_persistence.py` (3 testes: caso
`create_new` confirma mesmo `project.id`, nenhuma duplicação de
`ProjectExternalId`, contagem de projetos inalterada; caso
`update_existing` confirma reaplicação do campo; rejeição de um registo
nunca revertido) e `tests/test_migration_api.py` (2 testes: ciclo completo
via API — promover → reverter → repetir → promover, mesmo `project_id`; e
a permissão `migration.resolve` exigida, PM sem essa permissão recebe
403).

## D-037 — Ingestão controlada para staging: comando administrativo, modo staging-only, contagens de revisão

**Decisão:** `app/cli/ingest_staging.py` — comando de linha de comandos
(`python -m app.cli.ingest_staging --file <export.json> [--actor-email
...]`), a única forma de invocar `ingest_export` fora dos testes. Nunca um
endpoint HTTP (D-026 já excluía isso deliberadamente da API).

- **Modo staging-only:** `assert_staging_only_environment` recusa-se a
  correr com `APP_ENV=production` — a migração real passa sempre primeiro
  por `staging` para revisão manual da fila de conflitos
  (docs/DATA_MIGRATION_RUNBOOK.md), nunca diretamente para produção por
  este comando. `local`/`test` continuam permitidos, para ensaiar o fluxo
  com fixtures sintéticas. Segunda barreira independente: em `production`
  real (configuração completa — D-032), `get_settings()` já teria
  bloqueado o processo inteiro no arranque (`AUTH_ENABLED`, PostgreSQL,
  etc.) antes mesmo deste comando correr — mas esta verificação cobre
  também o caso (impossível em produção real, mas possível num ambiente
  mal configurado) de alguém correr o comando com `APP_ENV=production`
  apontado a uma base de dados que não devia.
- **Contagens de revisão** (`app/migration/staging.py:summarize_import_batch`):
  `projects_seen`, `ready_to_promote`, `conflicts`, `distinct_pm_names`,
  `with_email`, `with_contact`, `with_coordinates` — sempre derivadas de
  `mapped_fields_json` já persistido, nunca relidas do payload bruto (para
  nunca divergir de `_map_legacy_fields`). Nunca inclui nada sobre
  `projects` — só sobre os registos de staging deste lote.
- **`--actor-email` opcional** — quando fornecido, tem de corresponder a um
  `User` ativo já existente (nunca inventa nem ignora silenciosamente um
  email desconhecido); grava `ImportBatch.started_by_person_id`.
- **Nunca escreve em `projects`** (comportamento herdado de `ingest_export`,
  sem alteração) — a mensagem final do comando lembra sempre isto e aponta
  para o endpoint de revisão da fila de conflitos.

**Testado em** `tests/test_ingest_staging_cli.py` (10 testes): barreira
staging-only (produção rejeitada, os restantes ambientes permitidos);
nunca escreve em `projects`; payload preservado verbatim; contagens
corretas contra a fixture sintética (`synthetic_legacy_export.json`, 3
projetos: 2 PMs distintos, 2 com email, 2 com contacto, 2 com
coordenadas); resolução de `--actor-email` (existente, desconhecido,
omitido). Validado manualmente também via linha de comandos: recusa
correta em `APP_ENV=production` (bloqueado já pela validação de
configuração — D-032) e execução completa com resumo correto em `local`.

## D-038 — Roadmap funcional reordenado: Dashboard → Workflow → Migração → Inventário → Graph → Claude

**Decisão:** `docs/PLAN.md` renumerado por pedido explícito — a ordem de
prioridade passa a ser Dashboard inicial (Fase 2, nova) → Workflow de
projetos (Fase 3, nova) → Migração real dos 295 projetos (Fase 4, era
Fase 2) → Inventário e pedidos de material (Fase 5, sem alteração de
número) → Microsoft Graph real (Fase 6, era Fase 3) → Claude — propostas
de agenda, preparação de emails e relatórios, sempre com aprovação humana
(Fase 7, era Fase 7, âmbito reduzido — ver abaixo). ClickUp real (Fase 8,
era Fase 4) e Biblioteca documental (Fase 9, era Fase 6) não faziam parte
da ordem de seis itens pedida — mantidos no roadmap, colocados depois
dessas seis, sem prioridade relativa inventada; cada secção documenta a
sua própria dependência técnica (ClickUp de Fase 4, Documental de Fase 6).

**Duas fases novas, só roadmap nesta revisão (sem implementação):**
- **Fase 2 — Dashboard inicial:** estatísticas semanais, trabalhos
  pendentes, visão operacional, visão comercial, férias e aniversários.
  Nenhuma métrica/campo obrigatório foi assumido — "férias e aniversários"
  não tem sequer modelo de dados hoje (`Person` sem data de nascimento,
  sem entidade de ausências). Registado como pergunta 18 em
  `docs/OPEN_QUESTIONS.md`.
- **Fase 3 — Workflow de projetos:** o modelo de dados
  (`phases`/`workflow_stages`/`workflow_subtasks`/
  `project_stage_progress`/`project_subtask_progress`) já existe desde a
  Fase 0, semeado só com um processo genérico de exemplo — carregar o
  processo real de 6 fases da Solcor e definir os requisitos para avançar
  de fase (hoje nada bloqueia isto) ficam como decisão de negócio,
  registada como pergunta 19.

**Consequência aceite:** a Fase 4 (Migração) só depende tecnicamente da
Fase 1, não das Fases 2/3 — a nova sequência é uma escolha de prioridade
de negócio, não uma dependência técnica; a tabela "Dependências entre
fases" em `docs/PLAN.md` documenta isto explicitamente para não passar a
impressão de um bloqueio que não existe. O âmbito da Fase 7 (Claude) fica
reduzido face à versão anterior do roadmap: a pesquisa documental (RAG)
sobre a biblioteca dependia da Biblioteca Documental, que passa a vir
depois (Fase 9) — fica registada como um incremento futuro de Claude,
não como parte do âmbito imediato desta fase.

**Nada disto implica trabalho de implementação nesta sessão** — pedido
explícito era só reordenar o roadmap, nunca implementar as integrações
externas ou o dashboard/workflow em si.
# Fase 1.5 — MVP dashboard/workflow

Pedido explicitamente pelo negócio como o MVP a entregar antes da Fase 2
(migração real dos 295 projetos) — ver a secção "MVP recomendado" em
`docs/PLAN.md` para a justificação de porque este MVP avança antes daquele.
Nenhuma integração real (Graph/ClickUp/Financial/Claude), sem envio de
email, sem eventos reais, sem mapas/inventário/pedidos de
material/biblioteca documental, sem migração de dados reais — tudo isso
continua fora de âmbito e documentado no roadmap (`docs/PLAN.md`).

## D-039 — `Task` como entidade nova, não reaproveitamento de `Phase`/`WorkflowStage`/`ProjectSubtaskProgress`

**Contexto:** já existia em `app/models/workflow.py` +
`app/models/project.py` um sistema de processo fixo — `Phase` →
`WorkflowStage` → `WorkflowSubtask` (catálogo) e
`ProjectStageProgress`/`ProjectSubtaskProgress` (progresso booleano por
projeto). O pedido deste MVP é uma tarefa genérica com responsável,
prioridade, prazo, notas, estado (`todo`/`in_progress`/`blocked`/`done`/
`cancelled`) e histórico de alterações — criável/editável livremente pelo
utilizador, não só um checklist de catálogo fixo.

**Decisão:** criar `app/models/task.py` (`Task`, `TaskHistory`) como
entidade nova, em vez de alargar `ProjectSubtaskProgress` com todos estes
campos. As duas estruturas **coexistem nesta fase, sem nenhuma migração de
dados entre elas** — `Phase`/`WorkflowStage`/`WorkflowSubtask` continuam
semeados (`seed_workflow`) mas sem endpoint nem UI ligados nesta fase (já
assim antes desta sessão — ver "Âmbito deixado de fora da Fase 1").

**Porquê não reaproveitar:** `ProjectSubtaskProgress` é uma tabela de
junção `(projeto, subtarefa) → done`, com a subtarefa definida uma vez no
catálogo (`WorkflowSubtask`) e partilhada por todos os projetos —
alargá-la para ter responsável/prioridade/prazo/notas próprios por
projeto exigiria duplicar `WorkflowSubtask` por projeto (perdendo a
vantagem de catálogo único) ou mover esses campos para uma tabela nova de
qualquer forma. Criar `Task` direta e simples é menos código e mais claro
do que forçar um encaixe.

**Consequência assumida:** o sistema tem agora dois modelos de "trabalho a
fazer" com propósitos ligeiramente diferentes — decisão consciente,
registada aqui e em `docs/OPEN_QUESTIONS.md` como pergunta em aberto para
uma fase futura decidir se compensa unificar (ex.: `WorkflowSubtask`
passar a gerar automaticamente uma `Task` por projeto).

## D-040 — Máquina de estados de `Task`: `blocked` nunca salta direto para `done`; `done`/`cancelled` só reabrem para `todo`/`in_progress`

**Decisão** (`app/services/tasks.py:TASK_TRANSITIONS`):

```text
todo         -> todo, in_progress, blocked, done, cancelled
in_progress  -> in_progress, todo, blocked, done, cancelled
blocked      -> blocked, todo, in_progress, cancelled       (nunca done)
done         -> done, todo, in_progress                     (reabertura)
cancelled    -> cancelled, todo                              (reabertura)
```

Uma transição para o mesmo estado é sempre um no-op permitido (sem gerar
histórico); qualquer transição fora desta tabela é rejeitada com `400` e
sem qualquer escrita (`InvalidTaskTransition`,
`app/api/routes_tasks.py`).

**Porquê:** o pedido explícito era "criadas, editadas, atribuídas,
concluídas, reabertas" — não uma máquina de estados detalhada, por isso a
regra concreta é uma decisão de implementação, não um requisito do
negócio (registado aqui para revisão, não assumido como definitivo). A
única regra de negócio considerada não-arbitrária: uma tarefa bloqueada
não devia poder "saltar" para concluída sem primeiro ser desbloqueada —
sinaliza um erro operacional real (ex. marcar como feito por engano sem
resolver o bloqueio). `done`/`cancelled` só reabrirem para `todo`/
`in_progress` (nunca um do outro diretamente) mantém o histórico legível:
reabrir sempre volta ao início do fluxo ativo, nunca troca diretamente
entre dois estados terminais.

`completed_at` é sempre derivado do lado do servidor a partir da
transição de/para `done` — nunca um campo editável em `TaskUpdate`
(`app/schemas/tasks.py`), para não haver uma segunda fonte de verdade
sobre "quando foi concluída".

**Testes:** `tests/test_tasks_api.py` (transição válida com histórico e
`completed_at`; `blocked → done` rejeitado; `cancelled` só reabre para
`todo`; reabrir `done` limpa `completed_at`).

## D-041 — Dashboard: endpoint de resumo único, calculado inteiramente no servidor; semana sempre em Europe/Lisbon; indicadores operacionais só contam projetos ativos

**Decisão:** `GET /api/dashboard/summary` (`app/services/dashboard.py`)
devolve todos os indicadores da página inicial já calculados e já
filtrados pela visibilidade do utilizador — o frontend nunca soma/filtra
listas completas para produzir uma métrica (requisito explícito: "os
dados devem vir de endpoints próprios de resumo/dashboard").

**Fuso horário centralizado:** `app/utils/timezones.py` (`today_lisbon()`,
`week_range_lisbon()`) é o único ponto que sabe que "hoje"/"esta semana"
usam `Europe/Lisbon` — usado por `Task.is_overdue`,
`app/services/tasks.py` (filtro `overdue_only`), e
`app/services/dashboard.py`. Sem isto, um servidor alojado noutro fuso
(UTC, por exemplo) calcularia "esta semana" de forma diferente do que uma
pessoa em Portugal veria no calendário. Dependência nova: `tzdata` — o
Windows (e alguns Linux mínimos) não trazem a base de dados IANA que
`zoneinfo` precisa; confirmado neste ambiente de desenvolvimento
(`ZoneInfoNotFoundError` sem o pacote).

**Só projetos ativos entram nos indicadores operacionais** —
`active_projects_count`, "a começar em 30 dias", "sem PM", "dados em
falta" já filtravam por `is_active` desde a primeira versão; durante a
verificação manual em navegador desta sessão encontrou-se um bug real: as
tarefas de um projeto inativo (`Instalação Sintética H — Inativa`, com
checklist padrão semeada de propósito para testar isto) apareciam em
"visitas técnicas pendentes"/"comissionamentos pendentes"/"tarefas
atrasadas", porque esses indicadores vinham de `visible_tasks_query` sem
o mesmo filtro. Corrigido filtrando pelas tarefas do **próprio projeto**
(`t.project.is_active`), não pela lista de projetos ativos já calculada —
para não excluir por engano uma tarefa atribuída diretamente ao
utilizador num projeto ativo que não é o seu como PM. Teste de regressão:
`tests/test_dashboard.py::test_tasks_of_inactive_projects_never_appear_in_operational_lists`.

**Testes:** `tests/test_dashboard.py` (escopo por perfil, semana em
Europe/Lisbon, cada indicador com pelo menos um caso semeado real).

## D-042 — `Absence`: modelo mínimo, sem fluxo de aprovação nesta fase

**Decisão:** `Absence` (`app/models/absence.py`) tem só os campos
pedidos — pessoa, data inicial, data final, tipo (`ferias`/
`baixa_medica`/`outro`), nota, estado (`aprovada`/`cancelada`). Criar uma
ausência já a marca `aprovada` — não existe um estado `pendente` nem um
passo de aprovação por outra pessoa. Depois de criada, só `status` e
`note` são editáveis (`AbsenceUpdate`) — alterar datas/pessoa/tipo exige
cancelar e criar de novo, para o registo nunca ficar ambíguo sobre "o que
mudou realmente" sem precisar de histórico próprio (ao contrário de
`Task`/`Project`, `Absence` não tem uma tabela de histórico — âmbito
deliberadamente mínimo).

**Porquê:** o pedido foi "criar entidade... e uma interface simples para
consultar e registar férias" — não descreveu um fluxo de
pedido→aprovação. Assumir `aprovada` por omissão evita inventar um
fluxo que o negócio pode não querer. **Registado como pergunta em
aberto** em `docs/OPEN_QUESTIONS.md`: se for necessário um fluxo real de
aprovação (ex. PM pede, Chefe aprova), isto exige um novo estado
`pendente` e uma ação de aprovação — mudança pequena e aditiva quando
decidido.

**Testes:** `tests/test_absences_api.py` (criação fica `aprovada`, datas
inválidas rejeitadas, permissões por perfil, cancelamento).

## D-043 — Aviso de fotos pendentes: reaproveita a tarefa padrão `fotos_drive`, sem novo campo booleano

**Decisão:** o pedido "quando uma tarefa de visita técnica ou
comissionamento for concluída, mostrar um aviso persistente para
confirmar que as fotos foram colocadas na Drive" é resolvido inteiramente
a partir das tarefas já existentes — `ProjectRead.photos_pending_warning`
(`app/services/projects.py:compute_project_task_summary`) é `True` quando
pelo menos uma tarefa `visita_tecnica`/`comissionamento` está `done` **e**
a tarefa `fotos_drive` desse projeto ainda não está `done`. Sem nenhum
campo novo em `Project` nem em `Task` — o aviso desaparece sozinho assim
que alguém marcar "Colocar fotos na Drive" como concluída.

**Porquê:** a checklist padrão de 5 tarefas por projeto já inclui
"Colocar fotos na Drive" como a última etapa (pedido explícito da secção
2) — usá-la como o próprio sinal do aviso evita um segundo lugar para a
mesma informação poder divergir (ex. um booleano `photos_confirmed` que
alguém esquece de sincronizar com o estado real da tarefa).

**Nesta fase o aviso é só informativo** (banner na página do projeto,
ícone ⚠️ na lista de projetos) — nunca bloqueia nenhuma ação, tal como
pedido explicitamente ("nesta fase o aviso é apenas interno; não fazer
integração com a Drive").

**Testes:** `tests/test_project_task_summary.py` (aviso só quando visita/
comissionamento concluída e fotos não; desaparece ao concluir fotos);
validado também manualmente no browser (ver verificação end-to-end desta
sessão).

## D-044 — Visibilidade de férias/aniversários no dashboard ligada a `absence.view_all`/`absence.view_own`

**Decisão:** quem tem `absence.view_all` (Chefe de Operações,
Administrador) vê as férias/ausências e os aniversários de toda a gente
no dashboard; quem só tem `absence.view_own` (PM, Comercial, Financeiro)
só vê os seus próprios — nunca os de terceiros. O mesmo par de permissões
controla os dois indicadores (não há uma permissão separada só para
aniversários) porque são a mesma categoria de informação pessoal de baixa
sensibilidade, tratada com o mesmo nível de acesso.

**`PersonRead` (`GET /api/people`, disponível a qualquer utilizador
autenticado para preencher filtros/dropdowns) nunca inclui `birth_date`**
— só o endpoint do dashboard expõe data de nascimento, e só ao subconjunto
de pessoas que a permissão do utilizador autoriza (`BirthdayMini`, via
`_birthday_scoped_people_query` em `app/services/dashboard.py`). Evita que
adicionar `birth_date` a `Person` vaze essa informação por um caminho não
pensado para isso.

**Porquê esta escolha e não "todos veem tudo":** o pedido dizia
explicitamente "não expor informação sensível desnecessária" na secção de
férias/aniversários — restringir por omissão é mais seguro do que expor
por omissão e ter de restringir depois. **Registado como pergunta em
aberto** em `docs/OPEN_QUESTIONS.md`: pode ser que o negócio prefira que
todos vejam as férias/aniversários da equipa toda (prática comum em
empresas pequenas) — mudar é trivial (dar `absence.view_all` a mais
perfis), mas decidido aqui pelo lado mais restritivo até confirmação.

**Testes:** `tests/test_dashboard.py::test_pm_without_absence_view_all_only_sees_own_birthday`.

## D-045 — Matriz de permissões alargada: `task.*`/`absence.*`, e o que cada perfil ganhou

**Decisão** (`app/security/catalog.py`):

| Permissão | Chefe Operações | PM | Comercial | Financeiro |
|---|---|---|---|---|
| `task.view_all` / `task.view_own` | `view_all` | `view_own` | `view_all` | `view_all` |
| `task.edit_all` / `task.edit_own` | `edit_all` | `edit_own` | — | — |
| `absence.view_all` / `absence.view_own` | `view_all` | `view_own` | `view_own` | `view_own` |
| `absence.manage_all` / `absence.manage_own` | `manage_all` | `manage_own` | `manage_own` | `manage_own` |

`can_edit_task`/`can_create_task`/`can_view_task` e
`can_manage_absence`/`can_view_absence`/`can_create_absence_for`
(`app/security/permissions.py`) seguem exatamente o mesmo padrão já
estabelecido por `can_edit_project`/`can_view_project` — nunca um "papel"
lido do cliente, sempre a permissão + a relação (PM do projeto, ou
responsável direto pela tarefa/ausência).

**Comercial e Financeiro passam a ter `task.view_all`** (consistente com
o `project.view_all` que já tinham) mas **não** `task.edit_all`/`_own` —
continuam só de leitura sobre tarefas, tal como já eram só de leitura
sobre projetos (`test_comercial_is_read_only_on_tasks`). Nenhuma alteração
a permissões pré-existentes (`project.*`, `cost.*`, etc.) — só aditivo.

**Sobre dados financeiros na vista Comercial** (requisito explícito: "a
vista Comercial não deve mostrar dados financeiros que não tenha
permissão para consultar"): nenhum indicador do dashboard, da lista de
projetos, ou de tarefas desta fase depende de `cost.view` ou mostra
qualquer valor monetário — o módulo Financial está inteiramente fora
deste MVP. O requisito fica automaticamente satisfeito por
não haver dado financeiro nenhum para mostrar; quando a Fase 5
(custos/margens) for construída, quem desenhar essas vistas tem de
repetir este cuidado explicitamente (não há nada nesta fase que o faça
automaticamente para telas futuras).

## D-046 — Frontend: Vitest + Testing Library como primeira infraestrutura de testes automatizados

**Decisão:** `vitest`, `@testing-library/react`, `@testing-library/jest-dom`
e `jsdom` adicionados a `devDependencies`; configuração em
`frontend/vitest.config.ts` (ambiente `jsdom`, `globals: true`, setup em
`src/setupTests.ts`); `npm test` corre `vitest run`. Não existia nenhuma
suite de testes de frontend antes desta fase (`docs/PLAN.md` já
documentava isto como lacuna conhecida — "Frontend (além do build e
validação manual): sem testes automatizados de UI ainda").

**Cobertura desta fase:** funções puras (`src/utils/dates.ts`,
`src/utils/dates.test.ts`), invariantes da máquina de estados espelhada no
cliente (`src/api/taskTransitions.test.ts` — mesma tabela de D-040, só
para desenhar a UI, nunca a fonte de verdade), e um teste de fumo do
painel inicial com a API mockada (`src/pages/Home.test.tsx`) confirmando
que os indicadores devolvidos pelo endpoint aparecem no ecrã. Não é
cobertura exaustiva de componentes — âmbito deliberadamente pequeno para
esta fase, ver `docs/OPEN_QUESTIONS.md` sobre Playwright/Cypress
end-to-end como possível passo seguinte.

## D-047 — `/` passa a ser o painel operacional; conteúdo anterior movido para `/status`

**Decisão:** `frontend/src/pages/Home.tsx` (novo) é a página inicial —
antes, `/` redirecionava para `/projects` e a página `Dashboard.tsx`
(saúde do backend + utilizador de desenvolvimento) vivia em `/status`.
Esse conteúdo técnico foi preservado tal como estava, só renomeado para
`SystemStatus.tsx`, continua acessível em `/status` como diagnóstico —
nada foi perdido, só deixou de ser a primeira coisa que se vê ao entrar
(requisito explícito: "criar a página `/` como página principal depois do
login").

**Testes:** `tests/test_dashboard.py` (backend); `Home.test.tsx`
(frontend, ver D-046).

## D-048 — Integração de PR #1 (hardening) + PR #2 (MVP) em `mvp-ready`

**Contexto:** os dois PRs foram desenvolvidos em paralelo a partir do
mesmo commit em `main` (`b39be01`), cada um continuando a numeração de
decisões a partir de D-031 — resultando em duas séries de decisões D-032
a D-040/D-038 incompatíveis, e conflitos reais em `docs/PLAN.md`,
`docs/DECISIONS.md`, `docs/OPEN_QUESTIONS.md`, `README.md`,
`.github/workflows/ci.yml` e `frontend/package.json`/`vitest.config.ts`.

**Decisão:**
1. `mvp-ready` parte de `origin/main`, integra primeiro
   `staging-prod-hardening` (fast-forward, sem conflitos — as duas séries
   de commits não se sobrepõem em código) e só depois
   `mvp-dashboard-workflow` (onde os conflitos reais acontecem).
2. As decisões do MVP (D-032 a D-040 na numeração original do PR #2) foram
   renumeradas para D-039 a D-047, preservando a numeração D-032 a D-038
   do hardening (PR #1) inalterada — evita reescrever qualquer referência
   já feita a D-032..D-038 fora deste merge.
3. `docs/PLAN.md`: a numeração de fases do hardening (Fase 4 = Migração,
   Fase 5 a 9 = Inventário/Graph/Claude/ClickUp/Biblioteca) foi mantida
   sem alteração — evita quebrar as várias referências cruzadas a "Fase N"
   espalhadas pelo documento. As antigas Fase 2 (Dashboard inicial) e
   Fase 3 (Workflow de projetos), que eram só roadmap por implementar,
   foram anotadas como cobertas pela nova Fase 1.5 (MVP, implementada) —
   ver essas secções para o detalhe de o que ficou coberto e o que não
   (o processo fixo `Phase`/`WorkflowStage` continua sem endpoints).
4. `frontend/package.json`: Vitest mantido em `3.2.7` (nunca voltar a
   2.x — vulnerabilidade crítica que motivou o hardening). `vite`
   atualizado de `5.4.11` para `6.4.3` — necessário para eliminar
   GHSA-fx2h-pf6j-xcff (`server.fs.deny` bypass no Windows, severidade
   alta, CVSS 7.5), que não tem correção na série 5.x; compatível com
   `@vitejs/plugin-react@4.3.4` (aceita `vite ^6.0.0`) e com a suite
   Vitest existente — `npm run lint`/`npm test`/`npm run build`
   confirmados depois da atualização. Vulnerabilidades moderadas
   remanescentes (`@vitest/mocker`/`vitest` — precisa de Vitest 4.x;
   `react-router`/`react-router-dom` — precisa de major 7.x) não foram
   corrigidas nesta revisão para não forçar upgrades major
   desnecessários fora do que foi pedido — mesma política já registada
   acima para o `npm audit` da Fase 1.
5. `.github/workflows/ci.yml`/`vitest.config.ts`: combinados sem perda —
   o job de frontend corre `lint` + `test` (Vitest) antes do `build`
   (D-039 do PR #2, preservado), e a configuração de testes junta
   `globals`/`setupFiles` (suite de UI, D-046) com o `include` explícito
   do hardening.
6. `Task` mantém-se como a única unidade operacional usada pelo MVP; os
   modelos antigos `Phase`/`WorkflowStage`/`WorkflowSubtask` não foram
   tocados nem migrados — decisão explícita de não arriscar uma migração
   de dados agora (ver `docs/OPEN_QUESTIONS.md` perguntas 22 e 24). Um
   futuro formulário de visita técnica/comissionamento tem de escolher
   uma única fonte de verdade entre as duas antes de ser construído.

**Validação pós-merge:** 224 testes de backend a passar + 2 skipped
(SQLite; PostgreSQL não pôde ser validado neste ambiente Windows por
falta de Docker — mesmo bloqueio já documentado em D-021 — fica para o
job `backend-postgres` do CI em `GitHub Actions`); 18 testes Vitest no
frontend; `npm run build`/`npm run lint` sem erros; testado manualmente
no browser com os 5 utilizadores sintéticos do seed (permissões de
PM/Chefe/Comercial/Financeiro/Admin, aviso de fotos pendentes,
transições de estado inválidas bloqueadas, validação de datas de férias,
projeto inativo excluído do dashboard, fluxo de ingestão para staging
com contagens/conflitos/promoção/rollback).

## D-049 — Preparação para staging: piloto de importação, seed bloqueado, .env.staging.example

**Contexto:** antes de um primeiro piloto com dados reais em staging,
faltavam três coisas: uma forma segura de testar 5 a 10 projetos reais
sem arriscar os 295 de uma vez; uma barreira de código (não só
disciplina documentada) contra o seed sintético correr em staging; e
exemplos de configuração dedicados a staging, distintos dos de
local/dev, com todos os valores obrigatórios já assinalados.

**Decisão:**

1. `app.migration.staging.ingest_export` ganha `only_external_ids`,
   `limit` e `dry_run`, expostos em `app.cli.ingest_staging` como
   `--only-ids`, `--limit`, `--dry-run` — permite pré-visualizar
   (contagens, conflitos) e depois ingerir só um subconjunto do export
   real, sem tocar nos restantes 285-290 projetos. `dry_run=True` corre
   exatamente a mesma lógica (incl. deteção de duplicados contra a base
   de dados real) mas nunca commita — o chamador reverte a transação
   depois de ler o resumo, para não deixar nenhum vestígio nem em
   `import_batches`/`staging_project_records`.
2. `app.cli.ingest_staging` recusa-se a ler um ficheiro que esteja
   dentro da árvore de trabalho do Git e que **não** esteja coberto pelo
   `.gitignore` (`assert_file_is_not_trackable_by_git`) — uma segunda
   barreira, em código, contra um export com dados reais ser
   acidentalmente `git add`ado, além da disciplina manual já documentada
   em `docs/DATA_MIGRATION_RUNBOOK.md`. Nunca falha "a fechado": qualquer
   erro a invocar o Git (ausente, timeout, ambiente sem repositório)
   deixa passar — o disparador real (`.gitignore` + revisão manual de
   `git status`) continua sempre ativo.
3. `app.migration.seed_dev.run_seed()` recusa-se a correr em
   `staging`/`production` (`assert_seed_allowed_environment`, mesma
   barreira `HARDENED_ENVIRONMENTS` de `app/config.py`) — antes desta
   revisão, nada impedia tecnicamente correr o seed sintético contra uma
   base de dados de staging, só a disciplina documentada em
   `docs/STAGING_CHECKLIST.md`.
4. `backend/.env.staging.example` e `frontend/.env.staging.example`
   (novos, distintos de `.env.example` de local/dev): todos os valores
   obrigatórios em staging já com placeholder explícito (nunca um valor
   plausível-mas-falso que alguém possa esquecer-se de substituir),
   comentários a explicar a origem de cada um (qual app registration
   Entra ID, qual secção do runbook). `docs/STAGING_RUNBOOK.md` (novo) é
   o procedimento operacional completo — comandos exatos para as duas
   app registrations Entra ID, PostgreSQL, migrações, os 5 utilizadores,
   health checks, logs, backups/rollback, testes de aceitação, o piloto
   de 5 a 10 projetos, e como parar o ambiente; `docs/STAGING_CHECKLIST.md`
   passa a ser só o registo de sign-off, apontando para lá.

**Por decidir, não assumido nesta revisão (ver `docs/OPEN_QUESTIONS.md`):**
quem cria `Person`/`User`/`UserRole` reais em staging antes do primeiro
provisionamento (não existe ainda um script de seed dedicado a staging,
só o SQL/Python manual documentado em `docs/STAGING_RUNBOOK.md` secção
9.1); alojamento concreto (condiciona os comandos exatos de arranque,
logs e backups automáticos); "who can consent" no scope
`access_as_user`; ativar `ENTRA_JIT_LINK_BY_EMAIL` em staging (por
omissão, desligado).

**Testes:** `tests/test_ingest_staging_cli.py` (+8 — dry-run, subconjunto
por IDs/limite, barreira do Git), `tests/test_seed_dev_staging_guard.py`
(4, novo).

## D-050 — Bootstrap idempotente de utilizadores de staging, Dockerfiles, docker-compose.staging.example.yml

**Contexto:** D-049 deixou explicitamente por resolver quem cria os
`Person`/`User`/`UserRole` reais em staging — só um procedimento manual
Python/SQL documentado na secção 9.1 do runbook
(`docs/OPEN_QUESTIONS.md` pergunta 26). Também não existia nenhum
Dockerfile nem `docker-compose` de staging — só o `docker-compose.yml`
de desenvolvimento local (Postgres), sem imagens do backend/frontend.

**Decisão:**

1. `app.cli.provision_staging` (novo, mesmo desenho de
   `provision_entra_user.py`/`ingest_staging.py` — núcleo testável
   separado do `main()`/argparse, erro de negócio numa exceção dedicada):
   lê um ficheiro JSON **externo ao repositório** (reutiliza
   `assert_file_is_not_trackable_by_git` de `app.cli.ingest_staging`, sem
   duplicar essa lógica) e, de forma **idempotente**, semeia o catálogo
   de papéis/permissões (reutiliza `seed_catalog()` de
   `app.migration.seed_dev` tal como está — já seguro em qualquer
   ambiente) e cria/atualiza exatamente os `Person`/`User`/`UserRole`
   indicados, associando `entra_object_id` quando fornecido (mesma regra
   de não-reatribuição de `link_user_to_entra_object_id`, mas idempotente
   quando o valor já corresponde). Nunca cria projetos/tarefas/dados
   sintéticos; nunca remove um papel existente que não esteja no
   ficheiro; nunca guarda password (não existe esse campo no modelo,
   autenticação é sempre delegada ao Entra ID). Rejeita email/papel/
   Object ID duplicados ou inválidos antes de escrever seja o que for
   (validação atómica). Exige `--confirm` para escrever — sem essa flag,
   comporta-se sempre como `--dry-run`. Cada criação/atualização é
   auditada em `auth_audit_log` (evento `admin_bootstrap_user`; ligação
   de `entra_object_id`, evento `admin_provision_link`, mesmo nome já
   usado por `provision_entra_user.py`).

   **Revisão de hardening (antes do merge do PR #5) — duas barreiras
   adicionais, ambas na CLI real (`main()`), nunca no núcleo testável:**
   - **Staging-only:** `assert_staging_environment` recusa `main()` fora
     de `APP_ENV=staging` — nunca `production` (fora do âmbito deste
     comando), nunca `local` (usar `app.migration.seed_dev`), nunca
     `test` (os testes chamam `bootstrap_staging_users` diretamente,
     nunca via CLI, para continuarem a correr em SQLite).
   - **`--actor-email` deixa de ser texto livre:** `main()` resolve o
     email a um `User` ativo e confirma a permissão `admin.manage_users`
     (`_resolve_and_authorize_actor`) antes de qualquer escrita — email
     desconhecido, utilizador inativo, ou utilizador sem essa permissão
     são todos recusados, e nada é escrito (nem o catálogo) se a
     autorização falhar. Um utilizador comum nunca consegue criar nem
     promover ninguém (incl. administradores) através deste comando.
     Exceção deliberada e estreita: se a base de dados ainda não tiver
     nenhum `User` (arranque a frio — o mesmo problema do "primeiro
     administrador" de qualquer sistema novo), a verificação é
     dispensada só nesse caso, porque não existe nenhum "utilizador
     comum" que pudesse abusar da ausência de verificação; assim que o
     primeiro `User` existir, todas as corridas seguintes voltam a
     exigir um ator autorizado. `AuthAuditLog.detail` passa a incluir o
     `user_id`/`person_id` reais do ator verificado (nunca só o email em
     texto livre, exceto no próprio caso de arranque a frio, onde ainda
     não existe nenhum `User` a referenciar).
2. `backend/Dockerfile` (multi-stage, utilizador não-root, `HEALTHCHECK`
   em `/health`, **nunca corre `alembic upgrade head` no arranque do
   container**) e `frontend/Dockerfile` (multi-stage, build Node com as
   `VITE_*` passadas por `--build-arg`, `VITE_ENABLE_DEV_LOGIN=false`
   fixado no Dockerfile — nunca um `ARG` —, servido por nginx com
   fallback de SPA). `docker-compose.staging.example.yml` (novo, raiz do
   repositório) compõe os dois + um serviço `backend-migrate` separado
   (sob `--profile migrate`, nunca corre com um simples `docker compose
   up`) — documenta explicitamente que o PostgreSQL de staging deve ser
   um serviço gerido/externo (o serviço `db` comentado no ficheiro é só
   para testar a composição localmente). Nenhum recurso cloud é criado
   por estes ficheiros; não decide o alojamento (`docs/OPEN_QUESTIONS.md`
   pergunta 25 continua aberta) — só torna o arranque repetível
   independentemente do alojamento escolhido depois.
3. `docs/STAGING_BOOTSTRAP.md` (novo) — procedimento executável do
   bootstrap, sem exigir conhecimento de código. `docs/STAGING_RUNBOOK.md`
   secção 9.1 passa a apontar para `provision_staging` em vez do
   procedimento manual; secção 2 ganha uma subsecção sobre logout/
   renovação de sessão (comportamento já implementado em
   `frontend/src/auth/msal.ts`, agora documentado do ponto de vista do
   operador); secção 7 ganha a opção de arranque por containers.
   `docs/STAGING_CHECKLIST.md` secções 4/5/7 atualizadas para
   referenciar o novo comando e os dois eventos de auditoria esperados.
4. `.github/workflows/ci.yml` ganha o job `docker-build` (novo) —
   `docker build` do backend e do frontend (este último com placeholders
   óbvios via `--build-arg`, nunca segredos reais) e
   `docker compose -f docker-compose.staging.example.yml config` para
   validar a composição, com um `backend/.env` temporário (placeholders,
   apagado no fim do job) — nenhum destes passos sobe containers nem
   precisa de PostgreSQL real. Resolve a ressalva "não foi possível
   validar localmente sem Docker" desta mesma revisão.

**Por decidir, não assumido nesta revisão (ver `docs/OPEN_QUESTIONS.md`):**
alojamento concreto dos containers (cloud vs. on-premises, fornecedor);
tenant Entra ID real; domínio de staging; "who can consent" no scope
`access_as_user`; ativar `ENTRA_JIT_LINK_BY_EMAIL` em staging.

**Testes:** `tests/test_provision_staging_cli.py` (30, +14 na revisão de
hardening) — idempotência, criação/atualização, rejeição de email/papel/
Object ID duplicados ou inválidos, nunca reatribui um `entra_object_id`
já ligado, nunca cria `Project`, `dry_run` sem rasto, barreira do
ficheiro Git reutilizada; e, novos: `assert_staging_environment` recusa
`production`/`local`/`test` e aceita `staging`; ator desconhecido,
inativo, e sem `admin.manage_users` são todos recusados; ator autorizado
tem sucesso; `AuthAuditLog` grava o `user_id`/`person_id` reais do ator;
nenhum registo (incl. catálogo) é escrito quando a validação do payload
ou a autorização do ator falha; exceção de arranque a frio funciona uma
única vez (sem nenhum `User` na base de dados) e deixa de se aplicar
assim que existe pelo menos um. Suite completa: 266 passed, 2 skipped
(SQLite). Dockerfiles/`docker-compose.staging.example.yml` continuam por
validar com `docker build`/`docker compose` reais neste ambiente (sem
Docker disponível na sandbox onde este PR foi preparado) — YAML validado
sintaticamente (`ci.yml` e `docker-compose.staging.example.yml`
carregados com PyYAML sem erro); o novo job `docker-build` do CI corre
isto a sério no GitHub Actions (que tem Docker disponível), a confirmar
quando o CI remoto correr.

## D-051 — MVP de demonstração: interface nova, arranque num comando, modo demo só em `local`

**Pedido:** uma demonstração visualmente desenvolvida, em português de
Portugal, que qualquer pessoa consiga levantar com um comando e dados
sintéticos, sem Entra ID, alojamento, Graph, Claude, Financial nem dados
reais. Guia operacional: `docs/MVP_DEMO.md`.

**Decisões:**

1. **Interface sem biblioteca de UI externa.** Design system próprio em
   `frontend/src/styles/app.css` (tokens de cor com contraste AA, sidebar,
   cartões, tabelas, badges, barras de progresso, alertas, estados de
   carregamento/vazio/erro, modais, notificações) e ícones SVG inline
   (`src/components/Icon.tsx`). Nenhuma dependência nova no
   `package.json` — menos superfície de ataque, funciona offline, sem
   fontes remotas. Responsivo: sidebar completa em desktop, compacta
   (só ícones) em tablet, gaveta em ecrãs estreitos; ligação "saltar para
   o conteúdo", foco visível, separadores com setas, modais com Escape e
   foco contido.
2. **Indicadores sempre da API.** O painel apresenta só o que
   `GET /api/dashboard/summary` devolve. Dois campos aditivos no
   servidor: `projects_photos_pending` (mesma regra de D-043, via
   `compute_project_task_summary`) e `week_overview` (por dia da semana
   em Europe/Lisbon: tarefas abertas com prazo, tarefas concluídas,
   pessoas ausentes). "Ausentes hoje"/"próximas" na página de férias
   também vêm do dashboard.
3. **Permissões efetivas expostas por recurso, não deduzidas no
   cliente.** `ProjectRead.editable_fields` (mesma regra de D-028/D-035:
   todos os campos com `project.edit_all`, só a allowlist PM com
   `project.edit_own_progress` no próprio projeto, nada caso contrário),
   `ProjectRead.can_manage_tasks`, `TaskRead.can_edit` e
   `AbsenceRead.can_cancel`. A UI só mostra o que estes campos permitem;
   o servidor continua a validar cada escrita (nenhuma regra de
   autorização mudou). `/me` ganha `display_name` e `role_labels`.
4. **Filtros novos no servidor, não no cliente:** `GET /api/projects`
   aceita `status` (derivado das tarefas, filtrado depois do cálculo —
   nunca uma segunda regra), `start_from`, `start_to`;
   `GET /api/tasks` aceita `priority`.
5. **`DEMO_MODE` (omissão `false`)** — informativo (banner na UI,
   `/health.demo_mode`), mas **bloqueia o arranque em staging/produção**
   (`_enforce_hardening_in_non_local_envs`), tal como `AUTH_ENABLED=false`
   ou SQLite. `/health` expõe também `dev_login_available`
   (`APP_ENV` local/test e `AUTH_ENABLED=false`); o ecrã de login só
   mostra os utilizadores de demonstração quando o build o permite
   (`devLoginEnabled`) **e** o servidor o confirma — contra staging/
   produção a secção nunca aparece, e uma sessão de demonstração antiga é
   descartada.
6. **Seed de demonstração separado do seed de desenvolvimento.**
   `app/migration/seed_demo.py` só acrescenta (14 projetos, 2 técnicos
   sem login, ausências, histórico), nunca altera os dados de
   `seed_dev.py` de que os testes dependem, nunca cria `User` (continuam
   5 — D-003), é idempotente (projeto marcador) e gera datas relativas a
   hoje. `app/cli/demo.py` (`setup` = `alembic upgrade head` + seeds;
   `reset --yes` = `downgrade base` + `upgrade head` + seeds) recusa
   qualquer `APP_ENV` que não seja `local` — mais restrito do que o seed
   de desenvolvimento (que também aceita `test`), antes de tocar na base
   de dados. Nunca imprime a password do `DATABASE_URL`.
7. **Docker da demo sem tocar nas imagens de staging.**
   `docker-compose.demo.yml` reutiliza `backend/Dockerfile` (migrações e
   seed num serviço `demo-setup` explícito que termina antes de o
   `backend` arrancar — mesmo princípio de D-050: migrações nunca no
   arranque da app) e usa um `frontend/Dockerfile.demo` próprio
   (`VITE_ENABLE_DEV_LOGIN=true`, API na mesma origem via
   `docker/nginx.demo.conf`). `frontend/Dockerfile` continua a fixar
   `VITE_ENABLE_DEV_LOGIN=false`. SQLite num volume próprio — PostgreSQL
   não é necessário para a demonstração. Portas publicadas só em
   `127.0.0.1`. Alternativa sem Docker: `scripts/demo_local.py`
   (Windows/Linux/macOS).
8. **CI:** `docker-build` constrói também `Dockerfile.demo`; job novo
   `demo-smoke` arranca a composição e verifica frontend, `/health`,
   painel com dados sintéticos, 401 sem sessão e idempotência do seed ao
   recriar os containers.

**Validado nesta máquina:** backend 291 passed + 2 skipped (SQLite, 25
testes novos em `tests/test_demo_mvp.py`); frontend `npm run lint`,
`npm test` (53 testes, 35 novos) e `npm run build`; migrações
round-trip (`upgrade head` → `downgrade base` → `upgrade head`) e
`alembic check` sem diferenças; `app.cli.demo setup/reset`; aplicação
percorrida no browser como Chefe, PM e Comercial (desktop e tablet);
build "mesma origem" do `Dockerfile.demo` servido por um proxy local
equivalente ao nginx. **Não validado localmente (sem Docker nesta
máquina):** `docker build`/`docker compose` — ficam a cargo dos jobs
`docker-build` e `demo-smoke` do CI.

# Fase 2 — MVP de Operações

As decisões D-052 a D-056 documentam a fatia 1 do MVP de Operações
(inventário com reservas, dados satélite de projeto, mapa, calendário
ligado a tarefas, permissões de tarefas revistas, metas e indicadores
fundidos com o histórico) — ver `docs/PLAN_OPERATIONS_MVP.md` para o
desenho completo. D-057 documenta a fatia 2, que fecha o que tinha
ficado para depois: importadores implementados (não só desenhados), UI
de mapa/planeamento/dados de projeto, e a tab de inventário por projeto.
Nenhuma integração externa real foi ligada (Graph/ClickUp/Financial/
Claude continuam mock/fallback); nenhum dado real entrou no repositório.

## D-052 — Tarefas: visibilidade global do PM, escrita por identidade (criador/atribuído), nunca por ser o PM do projeto

**Decisão:** `task.view_all` passa a ser concedida também ao papel PM
(mantendo `task.edit_own`) — um PM vê tarefas de todos os projetos, não só
os seus (`can_view_task`/`visible_tasks_query`). Em contrapartida,
`can_edit_task`/`can_create_task` deixam de usar
`task.project.pm_person_id == ctx.person_id` como critério de posse para
quem só tem `task.edit_own`: passa a ser
`task.created_by_person_id == ctx.person_id OR
task.assigned_to_person_id == ctx.person_id`. `create_task` força
`assigned_to_person_id = ctx.person_id` quando o ator só tem
`task.edit_own` e rejeita (400) qualquer tentativa de indicar outra
pessoa; `update_task` rejeita (400) por inteiro qualquer pedido que toque
`assigned_to_person_id` vindo desse mesmo ator — nunca reatribuição,
mesmo para si próprio.

**Porquê:** pedido explícito da secção de tarefas do MVP de Operações —
um PM deixa de estar limitado aos seus projetos para *ver* o que se
passa na operação (coordenação entre equipas), mas continua sem poder
alterar o trabalho de outra pessoa só por ser o PM do projeto onde essa
tarefa vive. `task.edit_all` (Chefe/Administrador) não muda.

**Testes:** `tests/test_tasks_api.py` — visibilidade global confirmada
(`test_pm_sees_tasks_from_every_project`), edição só por
criador/atribuído mesmo dentro do próprio projeto
(`test_pm_cannot_edit_task_of_own_project_not_created_by_or_assigned_to_them`),
nunca reatribuição (`test_pm_cannot_reassign_task_even_one_they_created`),
criação só atribuída a si mesmo
(`test_pm_can_only_create_task_assigned_to_self`), Chefe continua a
reatribuir livremente (`test_chefe_can_reassign_any_task`).

## D-053 — Inventário: reserva/consumo/libertação/devolução como operações distintas; Admin, Chefe e PM partilham o stock físico central

**Decisão:** `app/services/inventory.py` implementa as quatro operações
do pedido como funções distintas e transacionais sobre
`InventoryMovement` — nunca um total editável. `InventoryItem.min_stock`,
`InventoryMovement.quantity` e `MaterialRequestItem.quantity` passam de
`Float` para `Numeric(14,3)` (pedido explícito desta fase, alargando a
regra já aplicada a dinheiro desde D-018).
`InventoryLocation` (novo) modela `central`/`project`/`vehicle`/
`supplier`; o seed cria uma única localização central
(`code="IDEALMINDE"`), nunca usada para decidir lógica de negócio por
comparação de texto.

`reserve_for_project` nunca deixa o disponível negativo;
`consume_from_project` exige reserva ativa suficiente no projeto (decisão
assumida — o pedido não define "consumo sem reserva", ver
`docs/OPEN_QUESTIONS.md` pergunta 29); `return_to_stock` aumenta o físico
central sem reabrir a reserva de origem (pergunta 30). Todas as operações
aceitam `idempotency_key` opcional — repetir a mesma chave devolve o
movimento já existente em vez de duplicar.

**Revisto depois do relatório inicial — PM recebe `inventory.manage_central`.**
A primeira versão desta decisão excluía o PM de `inventory.manage_central`
("opção mais segura" perante uma aparente contradição no pedido entre
secções). **O negócio confirmou explicitamente que essa leitura estava
errada:** Administrador, Chefe de Operações e PM podem todos gerir o
inventário central (entrada/ajuste), sem distinção — só
`allocate_project`/`consume_project`/`release_project` continuam
compostas com o âmbito de projeto já existente via `can_edit_project`
(reservar/consumir/libertar continuam limitados aos projetos que o PM
gere; entrada/ajuste não são um recurso por projeto). Corrigido em
`app/security/catalog.py` (`ROLE_PM` ganha `inventory.manage_central`) —
ver `docs/OPEN_QUESTIONS.md` pergunta 28 (resolvida).

**Testes:** `tests/test_inventory_ledger.py` (11, incluindo o exemplo
exato do pedido — 100 km entram, reserva 20, consome 5, liberta 10 ⇒
físico 95/disponível 90/reservado 5/consumido 5), `tests/test_inventory_api.py`
(11, permissões por perfil e por âmbito de projeto, incluindo a prova
ponta-a-ponta das seis operações que o PM tem de conseguir fazer).

## D-054 — Dados satélite de projeto (instalação/licenciamento/comunicação): três tabelas 1:1, nunca campos novos em `Project`

**Decisão:** `ProjectInstallationData`, `ProjectLicensingData`,
`ProjectCommunicationData` (novas, 1:1 com `Project`) em vez de alargar
`Project` — evita transformá-lo numa tabela com centenas de campos
opcionais. Uma única tabela de histórico partilhada,
`ProjectDataHistory` (`entity_type` distingue qual das três), em vez de
três tabelas de histórico quase idênticas. `PATCH` cria o registo na
primeira edição — nunca exige um passo de "criar" separado.

Permissões por domínio (`project.view_installation_data`,
`project.edit_communication_data`, etc.) compõem-se sempre com o âmbito
de projeto já existente (`can_view_project`/`can_edit_project`) — nunca
uma segunda lógica de "próprio projeto" duplicada por domínio.
`ProjectCommunicationData` nunca tem campos para PIN/PUK/password/login/
token — por desenho, não por validação de conteúdo (que não seria
fiável).

**Testes:** `tests/test_project_data_api.py` (9) — permissões por perfil
e por âmbito de projeto, criação na primeira edição, histórico por campo
alterado, nenhuma entrada duplicada quando o valor não muda.

## D-055 — Mapa, calendário ligado a tarefas: backend completo (UI implementada depois, ver D-057)

**Decisão:** `GET /api/map/data` devolve um único payload já filtrado
pela visibilidade do utilizador (projetos com/sem coordenadas,
fornecedores, pontos de recolha, pendências) — nunca listas completas
para o cliente filtrar. `ProjectIssue` pode ser convertida numa `Task`
(`related_task_id` liga as duas, nunca duplica a entidade).
`MAP_PROVIDER_ENABLED`/`MAP_TILE_URL`/`MAP_TILE_ATTRIBUTION` (novos,
`app/config.py`) tornam o provider de tiles configurável e opcional — sem
ele, o endpoint continua a funcionar, sem depender de um serviço externo.

`CalendarEvent` ganha `task_id`/`assigned_to_person_id`; a camada de
serviço valida sempre `task.project_id == event.project_id` antes de
gravar, em criação e edição — nunca confiado ao cliente. Continua
inteiramente local, sem Microsoft Graph (`graph_event_id` nunca
preenchido — D-010 mantém-se).

**Sem otimização automática de rotas**, por pedido explícito — a UI
implementada em D-057 só oferece seleção/ordenação manual e um link para
rota externa (Google Maps), nunca um cálculo de rota próprio.

**UI destas duas áreas, e das tabs de dados de projeto no detalhe do
projeto, implementadas numa fatia seguinte — ver D-057.**

**Testes:** `tests/test_map_api.py` (7), `tests/test_planning_api.py` (9)
— incluindo o bloqueio de uma tarefa de projeto diferente do evento.

## D-056 — Metas e indicadores: página única, reaproveita a definição de "instalação concluída" do dashboard

**Decisão:** `GoalPeriod` (+ `GoalPeriodHistory`) por trás de uma única
página "Metas e indicadores" — nunca duas entradas de menu separadas
("Metas"/"Dashboards"). Progresso (`realizado`/`percent`/`falta`/
`ritmo_esperado`/`projeção`) sempre calculado no servidor (mesma regra já
aplicada ao dashboard, D-041), nunca no frontend a partir de listas
completas. `expected_pace`/`projection` são quantizados a 3 casas
decimais — sem isto, divisão de `Decimal` produz dízimas com dezenas de
casas.

"Instalação concluída" reaproveita tal e qual a definição já usada pelo
dashboard (`Task.task_type == "comissionamento"` e `status == "done"`,
na data de `completed_at`) — nunca uma segunda definição divergente,
conforme o próprio pedido instrui explicitamente ("se o código existente
tiver fonte de verdade mais adequada, reutilizá-la e documentar").
`installations`/`projects_completed` e `kwp`/`power_installed`/
`power_delivered` produzem hoje o mesmo valor, por falta de dados para as
distinguir de facto — ver `docs/OPEN_QUESTIONS.md` pergunta 31.

**Testes:** `tests/test_performance_api.py` (8) — permissões, cálculo de
progresso a partir de tarefas reais, âmbito por PM vs. empresa inteira.

## D-057 — MVP de Operações, fatia 2: UI do mapa/planeamento, importadores implementados, tab de inventário por projeto

**Contexto:** uma auditoria contra o pedido original, feita depois do
relatório da fatia 1, apontou que várias peças descritas como "desenho
completo" ou "backend completo, sem UI" ainda não tinham interface nem
estavam realmente implementadas — nomeadamente o importador de notas
iniciais (documentado, não codificado), o mapa e o calendário de
planeamento (só API), e a ausência de qualquer forma de reservar/consumir
material por projeto a partir do browser. Esta decisão fecha essas
lacunas.

**Importador de notas iniciais — implementado (não só desenhado):**
`app/services/imports_notes.py` (extração de `<script type="application/
json" id="notas-iniciais-data">` de HTML via `html.parser`, nunca
`eval`/motor de JS; versão lida de `payload.formVersion`, nunca do nome
do ficheiro — testado explicitamente com um ficheiro chamado
`notas-iniciais-v11.html` cujo conteúdo é v12), `app/models/imports.py`
(`FieldImportBatch`/`Record`/`Conflict`), 4 endpoints
(`app/api/routes_imports.py`): preview (idempotente por hash),
`GET /{batch_id}`, listar/resolver conflitos, `apply` (exige confirmação
explícita e todos os conflitos resolvidos). UI em
`frontend/src/pages/ImportNotes.tsx` (arrastar ficheiro, preview,
resolução de conflitos, confirmação). Ver `docs/DATA_IMPORTS.md`.

**Documento original preservado, não só o payload extraído.** A primeira
versão desta funcionalidade guardava apenas `raw_payload_json` (o JSON já
normalizado) — uma auditoria de "criar auditoria"/"guardar o documento
original" confirmou que o ficheiro tal como foi submetido nunca ficava
persistido, impossibilitando confirmar uma importação contra a fonte
original. Corrigido com `FieldImportBatch.raw_document_text` (o texto
completo do ficheiro carregado) e `GET /api/imports/{batch_id}/document`
para o consultar — migração `f1134f80f657`.

**Importador de licenciamento (Excel) — confirmado implementado:**
`app/services/imports_licensing.py` + `app/cli/import_licensing.py`
(`--dry-run`/`--apply`/`--rollback`), nunca uma UI — decisão de segurança
mantida (ficheiro real nunca commitado, só a fixture sintética).

**Mapa (`/map`) e Planeamento (`/planning`) — UI implementada.**
`frontend/src/pages/Map.tsx`: Leaflet quando há `MAP_TILE_URL`
configurado, lista funcional sempre que não há (nunca depende de um
serviço externo para o resto da app funcionar); filtros, painel "sem
coordenadas" com edição manual, seleção múltipla + link de rota externa
(sem otimização automática, por pedido explícito), formulários de
fornecedor/ponto de recolha, pendências com conversão em tarefa.
`frontend/src/pages/Planning.tsx`: vistas de semana/mês/lista; filtros
todos/meus/por PM/por projeto/por responsável; criar e reagendar pelo
mesmo formulário; **deteção de conflitos de horário só no cliente**, a
partir dos eventos já carregados para o período visível — avisa
sobreposições para o mesmo responsável e exige confirmação explícita
antes de gravar, mas não bloqueia nem valida no servidor (o pedido não
especificava bloqueio rígido; o backend não tem essa restrição — ver
`docs/OPEN_QUESTIONS.md` pergunta 34).

**Tab "Inventário" no detalhe do projeto (nova).** Não existia nenhuma
forma de reservar/consumir/libertar/devolver material a partir do
browser — só `/inventory` (stock central) tinha UI. Adicionada uma tab
que mostra as necessidades de material do projeto e os seus movimentos,
com um formulário para as quatro operações — reaproveita os endpoints já
existentes e testados de `app/api/routes_inventory.py`
(`inventory.allocate_project`/`consume_project`/`release_project`,
validados sempre no servidor).

**Tarefas: cenário de dois PMs explicitamente testado.** Os testes já
cobriam "PM não edita tarefa de projeto sem PM" e "PM não edita tarefa de
outra pessoa no seu próprio projeto", mas não o caso pedido
explicitamente — uma tarefa de um projeto gerido por **outro PM**.
Adicionado `test_pm_can_view_but_not_edit_or_reassign_task_of_another_pms_project`
em `tests/test_tasks_api.py`, confirmando visibilidade (`task.view_all`)
sem direito de escrita nem de reatribuição.

**Seed:** `seed_dev.py:seed_calendar_events` acrescenta 3 `CalendarEvent`
sintéticos ligados a projetos/tarefas/pessoas reais, para `/planning` não
abrir vazio — mesma convenção das outras áreas do MVP (mapa, inventário,
metas).

**Testes:** +2 no backend (documento original preservado; cenário de
dois PMs) — 380 no total (+2 skipped); `tests/test_imports_notes.py` (16),
`tests/test_import_licensing_cli.py` (10), `tests/test_map_api.py` (7),
`tests/test_planning_api.py` (9) confirmados a passar. Frontend: +12
testes novos (`Map.test.tsx`, `Planning.test.tsx`) — 85 no total.
Validação visual manual de 22 cenários (login por perfil, todas as tabs
do projeto, mapa, planeamento, inventário por projeto, metas com todos
os filtros) contra dados de demonstração reais, incluindo o ciclo
completo notas→projeto→mapa→pendência→tarefa→calendário→inventário→metas.

## D-058 — Mapa operacional: `Task.category` e `attention` derivado (backend), reaproveitando o `/api/map/data` e o `InventoryLocation` já existentes

**Contexto:** um pedido nesta sessão descrevia um "Mapa Operacional" a
construir de raiz — `InventoryLocation`, endpoint `/api/operations-map`,
UI Leaflet nova — partindo do princípio de que nada disto existia ainda.
**Não era verdade:** `/api/map/data` (`app/api/routes_map.py`,
D-052/D-055), `InventoryLocation` (D-052), `ProjectIssue`/`PickupPoint`, e
a UI Leaflet de `/map` (D-057) já estavam implementados, testados, e
documentados (`docs/PLAN_OPERATIONS_MVP.md`, `docs/MAP_AND_PLANNING.md`,
`docs/INVENTORY_RULES.md`). Confirmado com o utilizador antes de
implementar (repositório como fonte de verdade, não o pedido colado) —
âmbito revisto para **só** as duas peças que de facto não existiam:
`Task.category` e um estado `attention` (green/yellow/red) derivado sobre
o endpoint já existente, sem UI nova nesta sessão, sem duplicar
`InventoryLocation`/mapa.

**`Task.category`** (`app/models/task.py`) — vocabulário pequeno e
controlado (`workflow|field|material|documentation|commercial|other`),
distinto de `task_type` (tipo funcional específico). `OPERATIONAL_TASK_CATEGORIES
= {field, material}` é a única definição no código (nunca strings
`"field"`/`"material"` soltas noutros ficheiros — `app/services/map.py`
importa a constante). Migração `25103ca9bfeb`: coluna `NOT NULL` com
`server_default` transitório (mesmo padrão de `f1134f80f657`), backfill
das 5 tarefas padrão via `DEFAULT_TASK_TYPE_CATEGORIES` (`visita_tecnica`/
`preparacao_instalacao`/`instalacao`/`comissionamento` → `workflow`,
`fotos_drive` → `documentation`); qualquer tarefa `custom` existente fica
em `other` — nunca inventada. `TaskCreate`/`TaskUpdate` validam contra
`TASK_CATEGORIES`; uma alteração de categoria gera `TaskHistory`, tal como
qualquer outro campo (nenhum endpoint dedicado).

**`attention` (green/yellow/red)** — nunca persistido, sempre calculado em
`app/services/map.py:_compute_attention` sobre `visible_projects_query`
(nunca `visible_tasks_query` — uma tarefa atribuída a alguém fora do
projeto que gere pode continuar visível em `/tasks`, mas nunca torna esse
projeto visível no mapa; testado explicitamente,
`test_task_assigned_to_pm_outside_their_projects_never_leaks_project_on_map`
em `tests/test_map_attention.py`). Regras: **red** se existir uma tarefa
operacional aberta (`category` em `field`/`material`, estado em
`OPEN_TASK_STATUSES`) `blocked`, `urgent`, ou atrasada (`Task.is_overdue`,
já em `Europe/Lisbon` — nenhuma lógica de fuso paralela); **yellow** se
não for red e existir uma tarefa operacional aberta, ou (só quando
`ctx.has_permission("inventory.view")`) material físico no local; **green**
caso contrário. Tarefas `workflow`/`documentation` nunca alteram
`attention` (testado). `next_operational_task` é determinístico
(due_date mais próxima → sem data por último → `created_at` → `id`).

**Material "no local" reaproveita o saldo reservado líquido já modelado**
(`reserva − liberta_reserva − consumo` por (item, projeto) — mesmo
conceito de `app/services/inventory.py:reserved_for_project`, D-053) —
este MVP não tem ainda um movimento de "entrega física" distinto de
"reserva", por isso não distingue as duas coisas; documentado aqui como
dívida técnica conhecida, não uma segunda fonte de verdade inventada.
Calculado em **uma única query agregada** (`GROUP BY project_id, item_id`
com `CASE`, portável SQLite/PostgreSQL), nunca uma chamada a
`reserved_for_project` por (item, projeto) num ciclo. `material_visible`
controla tudo: sem `inventory.view`, `has_material_on_site`/
`material_sku_count` ficam sempre `null` (nunca `false` — evita inferir
ausência de stock a partir de "sem permissão"), e material nunca torna um
pin amarelo para quem não o pode ver (testado).

**N+1 corrigido no mesmo endpoint (já existente antes desta sessão):**
`get_map_projects` fazia uma query de tarefas e uma de pendências **por
projeto**, e a rota chamava `compute_project_task_summary` (mais uma
query de tarefas) por projeto outra vez. Reescrito para 4 queries fixas,
independentes do número de projetos (projetos, tarefas de todos os
projetos visíveis, pendências agregadas por projeto, inventário agregado
por projeto) — `compute_project_task_summary` foi dividida numa função
pura (`compute_project_task_summary_from_tasks`, reaproveitada aqui) mais
o wrapper original inalterado para quem já a chama. Testado com
`test_map_data_query_count_does_not_grow_with_project_count`
(acrescenta 15 projetos com tarefa+movimento cada, confirma que o número
de queries não cresce proporcionalmente).

**`MapDataResponse.summary`** (novo) separa **`map_coverage_percent`**
(cobertura de coordenadas — problema de dados) de
**`operational_clean_percent`** (percentagem de projetos `green` — estado
operacional) sobre o mesmo denominador (`visible_active_projects`) — nunca
uma métrica de "limpeza" só que confunde as duas coisas (um projeto sem
coordenadas nunca é "sujo" por isso).

**Testes:** `tests/test_task_category.py` (9), `tests/test_map_attention.py`
(17, incluindo segurança de scope, as 9 regras de negócio de
red/yellow/green por categoria/estado pedidas, visibilidade de
inventário, 2 SKUs nunca se anulam, cobertura de coordenadas, resumo,
número de queries limitado, e os 5 cenários do seed abaixo) — 406 testes
de backend no total (+2 skipped), sem nenhuma regressão na suite
pré-existente. Frontend: inalterado nesta sessão (sem UI nova, por
decisão explícita de âmbito) — 85 testes Vitest continuam a passar,
`npm run build`/`npm run lint` sem erros (o payload só ganhou campos
novos, aditivos).

**Seed sintético (`app/migration/seed_dev.py:seed_sample_projects`)**
ganhou os 5 cenários do mapa operacional, sem projetos dedicados extra —
reaproveita projetos já existentes do seed de Fase 1.5, acrescentando só
duas tarefas operacionais novas: "Instalação Sintética F — PM Legado"
(green, nenhuma alteração — já não tinha tarefa field/material aberta),
"Instalação Sintética A — Início Próximo" (yellow — nova tarefa
`category=field`, `status=todo`, sem atraso), "Instalação Sintética B —
Atrasada" (red — nova tarefa `category=material`, aberta e atrasada;
distinta da tarefa de workflow já bloqueada nesse projeto, que nunca
conta), "Instalação Sintética de Demonstração" (yellow só por material
físico — reaproveita a reserva de cabo já existente em
`seed_map_and_inventory`, sem tarefa operacional nenhuma), "Instalação
Sintética Incompleta" (sem coordenadas — já assim, sem alteração).
Verificado manualmente contra o seed real (`python -m
app.migration.seed_dev` + `GET /api/map/data`) e testado em
`test_seed_covers_the_five_map_scenarios`. `seed_sample_projects`
continua idempotente (guarda existente `if db.query(Project).count() > 0:
return` — confirmado a correr o seed duas vezes sem duplicar).

**UI do mapa — implementada** (continuação desta sessão, depois de
confirmação explícita):
`frontend/src/pages/Map.tsx` colore os pins do Leaflet e o indicador na
lista funcional pelo `attention` devolvido pelo servidor
(`ATTENTION_COLORS`/`ATTENTION_TONES`/`ATTENTION_LABELS` — nunca
recalculado no frontend, `var(--success)`/`var(--warning)`/`var(--danger)`
já usadas no resto da app), mostra a barra `MapSummaryBar`
(`data.summary` — cobertura de coordenadas, estado operacional limpo,
projetos em atenção/críticos, mesmo padrão de `StatCard` já usado no
painel inicial), e o painel de detalhe (`Modal`) de cada instalação
mostra tarefas operacionais (com contagem de atrasadas/bloqueadas/
urgentes), a próxima ação determinística, e material — ou "sem permissão
para ver inventário" quando `material_visible=false` (nunca inventa um
"não há material" para quem não pode saber). `frontend/src/api/client.ts`
ganhou os tipos `MapAttention`/`MapNextOperationalTask`/`MapSummary` e os
campos novos em `MapProject`/`MapData`, espelhando exatamente o schema do
backend.

**Validado manualmente** contra o seed real (`/map`, utilizador Chefe):
os 5 cenários do seed (ver acima) aparecem corretamente — "Atenção"/
"Crítico"/"Sem pendências operacionais" na lista e no painel de detalhe,
resumo com 87.5% de cobertura / 62.5% limpo / 2 em atenção / 1 crítico
(números reais do seed sintético).

**Testes:** `tests/Map.test.tsx` ganhou fixtures completas para
`MapProject`/`MapData` (todos os campos novos) e um teste dedicado ao
resumo/attention — 86 testes Vitest no total (+1, era 85). `npm run
lint`/`npm run build` sem erros.

## D-059 — Mapa operacional: filtros por attention, pendências e material (UI-2)

Segunda fatia da UI do mapa (a seguir a D-058, que fechou o contrato do
backend e os pins/resumo por `attention`). Filtros novos em
`frontend/src/pages/Map.tsx`, feitos **no cliente** sobre o payload já
devolvido — sem endpoints novos, para os volumes atuais (~300 projetos):
**Atenção** (crítico/atenção/sem pendências operacionais), **Com
pendências** (pendências abertas OU tarefas operacionais abertas) e
**Material no local**.

A lógica vive em `frontend/src/utils/mapFilters.ts`
(`filterMapProjects`, função pura, testada sem Leaflet/jsdom em
`mapFilters.test.ts`) e nunca recalcula `attention` — só filtra pelo valor
que o servidor devolveu. O filtro "Material no local" só é oferecido
quando algum projeto tem `material_visible=true`; um `has_material_on_site`
`null` (sem `inventory.view`) nunca conta como "sem material" nem como
"com material".

Fora desta fatia (mantém-se para depois): filtro por cliente dedicado,
"só críticos" como atalho, "sem coordenadas" como filtro (já existe a
lista própria), e clustering de pins (UI-3).

**Testes:** +7 em `mapFilters.test.ts`, +1 em `Map.test.tsx` — 94 testes
Vitest no total (era 86). `npm run lint`/`build` sem erros; validado
manualmente contra o seed real ("Atenção = Crítico" reduz a lista a 1
instalação).

## D-060 — Mapa operacional: clustering de pins (UI-3) e filtro por cliente

Terceira e última fatia planeada da UI do mapa (a seguir a D-058/D-059).

**Clustering:** `leaflet.markercluster@^1.5.3` (+ `@types/leaflet.markercluster`),
o único plugin adicionado — compatível com Leaflet 1.9.4 e React 18.3, sem
qualquer atualização de major. Só as **instalações** são agrupadas; fornecedores,
recolhas e pendências ficam soltos (significados diferentes, poucos pontos).
O ícone do cluster usa a **pior `attention` dos pins agrupados**
(`clusterIcon` em `Map.tsx`, `var(--success|--warning|--danger)`), nunca as
cores por omissão do plugin, que se confundiriam com o semáforo. Cada pin
continua a abrir o mesmo painel de detalhe ao clicar.

**Filtro por cliente** (`MapFilters.client`, correspondência exata, opções
derivadas do payload). O atalho "só críticos" do plano não foi adicionado:
**Atenção → Crítico** já faz exatamente isso.

**Testes:** +1 em `mapFilters.test.ts` — 95 Vitest no total. O Leaflet não é
testado em jsdom (decisão do plano); o clustering foi validado manualmente
no browser com `MAP_PROVIDER_ENABLED=true` contra o seed real (cluster "2"
cor de atenção; pins individuais nas cores do semáforo).

Fora do MVP, por decisão do plano original (Fase F), mantém-se: criar
tarefas a partir do mapa, movimentos de stock, visitas, otimização de rotas.

## D-061 — Mapa operacional, Fase F (1/n): criar tarefa a partir da instalação selecionada

Primeira funcionalidade da Fase F do plano original, que só podia começar
depois de o mapa read-only e o contrato do backend estarem estáveis
(D-058 a D-060, todos integrados em `main`). A Fase F é feita **uma
funcionalidade por PR**, da de menor risco para a de maior.

**O que é:** o painel de detalhe de uma instalação (`Map.tsx`) ganha o botão
**Criar tarefa** (só visível com `task.edit_all` ou `task.edit_own`), que abre
`CreateTaskModal` (título, categoria — omissão `field` —, prioridade, prazo).
Depois de criar, o mapa é recarregado, porque o `attention` do projeto pode ter
mudado.

**Sem backend novo:** reaproveita `POST /api/tasks`. O servidor continua a ser a
única autoridade — um PM só cria no seu projeto e só atribuída a si (D-052),
categoria e prioridade são validadas contra `TASK_CATEGORIES`/`TASK_PRIORITIES`;
o botão escondido na UI é conveniência, nunca segurança. Um erro do servidor
(403/400) aparece no modal.

`frontend/src/api/client.ts` ganhou `TaskCategory`/`TASK_CATEGORY_LABELS` e o
campo `category` em `Task`/`TaskCreatePayload` (o backend já o devolvia desde
D-058, mas o tipo do frontend ainda não o conhecia).

**Testes:** +3 em `Map.test.tsx` (botão escondido sem permissão; criação com o
`project_id`/categoria/prioridade certos e recarga do mapa; título obrigatório)
— 98 Vitest no total. Validado no browser contra o seed real: uma tarefa
`material` urgente criada em "F — PM Legado" fez o projeto passar de verde a
"Crítico" e o resumo de 62.5% para 50% limpo / 1 para 2 críticos.

**Fica para as fatias seguintes da Fase F** (cada uma exige decisões próprias,
sobretudo as que mexem em stock): registar entrega/recolha de material (o ledger
físico ainda não distingue "reservado" de "entregue no local" — dívida de D-058),
visitas futuras, fornecedores no mapa com pedido, combinar vários trabalhos numa
deslocação e otimização de rota. Gamificação fica fora.
## D-062 — Mapa operacional, Fase F (2/n): visitas futuras

Segunda funcionalidade da Fase F (a seguir a D-061), escolhida por reaproveitar
o calendário já existente (D-055) e não mexer em stock.

**Backend (`GET /api/map/data`):** cada projeto ganha `next_visit`
(`{id, title, starts_at, ends_at, assigned_to_display_name}`),
`upcoming_visits_count` e `visits_visible`. "Visita futura" = `CalendarEvent` do
projeto, **não cancelado** e com início **no futuro**. Só a quem tem
`calendar.view`; sem essa permissão os dois campos ficam `null` (nunca "0
visitas" — mesma regra do material, D-058) e `visits_visible=false`. Não
alteram `attention`: uma visita agendada não é dívida operacional.

**Sem N+1:** +2 queries fixas, independentes do número de projetos (eventos de
todos os projetos visíveis; nomes dos responsáveis das próximas visitas). O SQL só
pré-filtra com 1 dia de margem e o corte exato "no futuro" faz-se em Python
(`_as_aware`, assume UTC para datetimes sem tzinfo), porque o SQLite compara
datetimes com e sem fuso de forma diferente do PostgreSQL. A próxima visita é
determinística (início mais próximo; desempate por id). O scope continua a ser
`visible_projects_query` — visitas de projetos fora dele nunca aparecem.

**Frontend:** a lista mostra "próxima visita" por instalação; o detalhe mostra a
próxima visita (com responsável) e o total agendado, ou "Sem permissão para ver o
calendário". O botão **Agendar visita** (só com `calendar.manage`) abre
`ScheduleVisitModal`, que cria um `CalendarEvent` via o `POST
/api/planning/events` existente — o servidor valida permissão e âmbito. A visita
fica como **rascunho local** (sem Outlook/Graph, D-010 mantém-se).

**Fusos horários:** o formulário usa `datetime-local` (hora de parede de Lisboa) e
converte com o novo `lisbonWallClockToIso` (`utils/dates.ts`) para um instante
com offset, correto no horário de Verão/Inverno e nas mudanças de hora. Não
repete o padrão de `Planning.tsx` (anexar `:00` a uma string sem offset, que o JS
interpreta na hora local de quem executa — a causa da falha de CI em D-058/CI).
Corrigir o `Planning.tsx` fica fora desta fatia, para não misturar âmbitos.

**Testes:** +5 backend (`test_map_visits.py`: mais cedo + contagem exata;
passadas/canceladas ignoradas; sem `calendar.view` => `null`; não altera
`attention`; sem fuga de scope) — 411 no total (+2 skipped). +10 Vitest (5 do
`lisbonWallClockToIso`, incluindo a mudança de hora de 29/03, e 5 de UI) — 108 no
total. Validado no browser contra o seed real: agendar 15/07/2099 09:00 gravou
`08:00Z`, contagem 1 -> 2, `attention` inalterado.

**Fica para as fatias seguintes:** entrega/recolha de material (ledger ainda não
distingue "reservado" de "entregue"), fornecedores no mapa com pedido, combinar
trabalhos numa deslocação, otimização de rota.

## D-063 — Planeamento: horas de Lisboa enviadas como instantes com offset

Correção de um defeito pré-existente em `frontend/src/pages/Planning.tsx`
(PR #13), descoberto ao investigar a falha de CI de `Planning.test.tsx`
(D-058) e confirmado ao implementar as visitas futuras (D-062).

**Problema.** O formulário de Planeamento trabalha em **hora de Lisboa**
(`toDatetimeLocalValue` formata com `Europe/Lisbon`), mas enviava
`"…T09:00:00"` **sem offset**. Com PostgreSQL (colunas `timestamptz`) o
servidor lê uma string sem offset como UTC; no horário de Verão o evento
aparecia **1 hora mais tarde** do que o utilizador escolheu. O mesmo padrão
afetava dois outros pontos: a deteção de sobreposições (`findConflicts`
comparava um instante "hora local de quem executa" com instantes reais) e o
filtro do intervalo visível (`starts_from`/`starts_to` de
`listCalendarEvents`).

**Correção.** Os três pontos passam a usar `lisbonWallClockToIso`
(`utils/dates.ts`, introduzido em D-062): converte a hora de parede de Lisboa
(valor de um `<input type="datetime-local">`) no instante UTC correspondente,
em ISO com offset. Só usa `Date.UTC` e `Intl` com `timeZone` explícito, por
isso é independente do fuso do browser/runner e correto no Verão/Inverno e nas
mudanças de hora (testado com 29/03/2026).

**Relação com o CI.** A falha original de `Planning.test.tsx` era este mesmo
padrão nos *fixtures* (datas sem offset, lidas na hora local do runner UTC). Foi
resolvida só nos testes, fixando `TZ=Europe/Lisbon` em `vitest.config.ts`
(D-058). Este D-063 corrige a causa na aplicação; o `TZ` do Vitest mantém-se,
porque os fixtures continuam a usar datas sem offset.

**Limitação conhecida.** Em **SQLite** (só desenvolvimento/testes) o servidor
devolve datetimes **sem offset**, porque o SQLite descarta o fuso; a
apresentação continua ambígua nesse motor. Em **PostgreSQL** (staging/produção)
o servidor devolve offset e fica correta. Não foi validado contra um
PostgreSQL real, só pela suite de frontend; o job `backend-postgres` do CI
não exercita o frontend. Confirmar num ambiente com PostgreSQL antes de
depender disto em produção.

**Testes:** +3 em `Planning.test.tsx` (09:00 de Verão → `08:00Z`; 09:00 de
Inverno → `09:00Z`; intervalo visível com offset). Contagem atual: 111 Vitest e
411 de backend (+2 skipped).

## D-064 — Inventário: entrega e recolha de material (Fase F, 3/n)

Terceira funcionalidade da Fase F e a única que mexe no livro de stock. Fecha
a dívida registada em D-058: o "material no local" do mapa era o **saldo
reservado**, porque não existia nenhum movimento de entrega.

**Como foi decidido.** Desenho aditivo proposto e confirmado com o negócio
antes de escrever código (mudava o significado de "material no local" no
mapa). A resposta sobre a recolha corrigiu uma premissa minha: a obra recebe
**mais do que o reservado** (excedente da transportadora, ou reforço
propositado como painéis de reserva), e esse excedente é o que se recolhe. O
desenho inicial limitava a entrega ao reservado e estaria errado.

**Modelo.** `MOVEMENT_ENTREGA`/`MOVEMENT_RECOLHA` e a coluna nova
`inventory_movements.from_site_quantity` (nullable, sem default — migração
`5cef0d14b6e6`, round-trip testado, sem backfill). `no_local = Σ entrega −
Σ recolha − Σ from_site_quantity(consumo)`. Detalhe e regras em
`docs/INVENTORY_RULES.md`.

**Porquê `from_site_quantity` e não um replay cronológico.** Abater o consumo
ao material no local exige saber a ordem entre entregas e consumos, mas
`created_at` usa `server_default=func.now()` (1 segundo em SQLite), pelo que
um replay seria não determinístico. Guardar no consumo quanto abateu torna o
saldo uma **soma independente da ordem**, calculável numa única query.

**O que NÃO mudou.** Reservar, libertar, consumir e devolver mantêm-se; o stock
físico central, o disponível e o reservado não são afetados por entregas/
recolhas (testado). O consumo continua a exigir reserva.

**Permissões** novas `inventory.deliver_project`/`inventory.collect_project`
para Administrador, Chefe de Operações e PM (PM só nos seus projetos, como
reservar/consumir); Comercial e Financeiro recebem 403.

**Mapa.** `has_material_on_site`/`material_sku_count` passam a vir de
`on_site_balances_by_project` (uma query agregada, sem N+1). Consequência
deliberada: material **reservado mas não entregue já não conta**; um projeto
**concluído com material ainda no local fica amarelo** (o exemplo do pedido
original). O seed ganhou uma entrega de 15 km ao projeto de demonstração para
o cenário "amarelo só por material" se manter.

**UI.** Separador Inventário do projeto: cartão **Material no local** (inclui
excedentes sem necessidade associada) e as ações **Entregar no local**/
**Recolher do local** no modal de movimentos.

**Limitação assumida.** Entrega/recolha não movem o stock central: material
que veio direto do fornecedor, ou que regressou ao armazém, é regularizado à
parte com `entrada`/`ajuste`. Não foi pedida nem decidida uma ligação
automática, para não inventar contabilidade de stock.

**Testes.** +25 backend (`test_inventory_on_site.py`: saldo, excedente acima da
reserva, recolha limitada, isolamento de stock/reserva, abate no consumo,
independência da ordem, movimentos antigos, idempotência, permissões, mapa,
projeto concluído) — 436 no total (+2 skipped); 3 testes do mapa atualizados
para a nova semântica. +6 Vitest (`ProjectDetail.inventory.test.tsx`) — 117.
Validado no browser contra o backend real: recolher 20 com 15 no local foi
recusado com a mensagem do servidor; recolher 5 e entregar 3 conectores
atualizaram o cartão; stock central (95/80/15) inalterado; o mapa passou a 2 SKUs.

**Por fazer na Fase F:** fornecedores no mapa com pedido de material, combinar
trabalhos numa deslocação, otimização de rota.

## D-065 — Mapa operacional, Fase F (4/n): otimização da ordem de paragens

Quarta funcionalidade da Fase F. Até aqui a rota era só um link externo pela
ordem de seleção, "sem otimização automática, por pedido explícito"
(`MAP_AND_PLANNING.md`); a otimização passou a ser pedida.

**Restrições já registadas e mantidas.** A otimização de rotas é sempre um
**cálculo determinístico do backend** (`ARCHITECTURE_PROPOSAL.md`, secção de
integrações) e o fornecedor de serviço de mapas/rotas continua por decidir
(`OPEN_QUESTIONS.md`). Por isso: **sem serviço externo de routing, sem
geocoding, sem chamadas de rede**.

**Distância em linha reta — uma aproximação assumida.** Usa-se a distância de
grande círculo (haversine). Serve para **comparar a ordem** das paragens, mas
não é a distância de condução: a API devolve `distance_model: "great_circle"`
e a UI diz "distâncias em linha reta (aproximação) — não são quilómetros de
condução". Estradas, portagens e tempos ficam fora; se forem precisos, é a
altura de decidir o serviço de routing.

**Algoritmo** (`app/services/route_optimization.py`). A primeira paragem é o
ponto de partida e fica sempre em primeiro. Com `round_trip` a rota fecha na
partida; sem ele, termina onde for mais curto.
- Até **12 paragens**: **ótimo garantido** (programação dinâmica sobre
  subconjuntos, Held-Karp).
- De 13 a **25** (máximo): vizinho mais próximo + 2-opt — boa, **não
  garantidamente ótima** (a resposta diz `method: "heuristic"` e a UI avisa).
- Determinístico: o mesmo pedido dá sempre a mesma rota (empates pelo menor
  índice). Pior caso medido: ~28 ms (12 exatas) e ~36 ms (25 heurísticas).

**API.** `POST /api/map/optimize-route` (`map.view`), só lê. O cliente envia só
`{kind, id}` de cada paragem (`project|supplier|pickup`) — **nunca coordenadas**
(o schema rejeita campos extra): o servidor resolve coordenadas e visibilidade,
com a mesma regra do mapa (`visible_projects_query`, só ativos). Uma paragem
inexistente, inativa ou fora do âmbito do utilizador dá **a mesma mensagem** (não
revela se existe nem o nome). Paragens repetidas e sem coordenadas são recusadas
(estas últimas nomeando-as). A resposta traz a ordem, a distância de cada
perna e acumulada, o total, a distância na ordem pedida e a poupança.

**UI.** No cartão "Rota externa": **Otimizar ordem**, opção **Voltar ao ponto de
partida**, lista ordenada com quilómetros e poupança. "Abrir rota" usa
**exatamente a ordem calculada pelo servidor**; o resultado é descartado se a
seleção ou a opção mudarem (deixa de valer).

**Testes.** +29 backend (`test_route_optimization.py`): o resultado exato é
comparado com **força bruta** sobre 180 conjuntos aleatórios de semente fixa
(2 a 7 paragens, aberto e com regresso); início fixo e cada paragem uma só vez;
determinismo; heurística vs ótimo (≤15% acima); limites; e o endpoint
(paragens mistas, coordenadas do cliente rejeitadas, mesma mensagem segura,
PM sem fuga de âmbito, sem escrita, 401) — 465 no total (+2 skipped). +7
Vitest — 124. Validado no browser contra o seed real: 5 paragens em ordem má
(1269 km) passaram a 704 km (ordem ótima), com a partida fixa.

**Por fazer na Fase F:** fornecedores no mapa com pedido de material (o pedido
de material ainda não existe como fluxo) e combinar vários trabalhos numa
deslocação.

## D-066 — Mapa operacional, Fase F (5/n): plano de deslocação

Quinta funcionalidade da Fase F: o "combinar vários trabalhos numa deslocação"
do plano original ("3 instalações, 5 pendências, 2 recolhas numa saída").

**O que conta como "trabalho" — decidido aqui, por não estar definido.** Não
havia definição, por isso escolhi a mais conservadora e deixo-a explícita: o
trabalho de uma instalação é o que já existe e é relevante para quem vai ao
local — **tarefas operacionais abertas** (`field`/`material`, a mesma regra do
`attention`, D-058; workflow, documentação e concluídas não contam), **pendências
abertas**, **material no local a recolher** (D-064) e a **próxima visita já
agendada** (D-062). Fornecedores e pontos de recolha são paragens sem trabalho
próprio, só com o texto livre dos materiais que fornecem.

**Só leitura, sem entidade nova.** O plano não cria tarefas, visitas nem
movimentos (testado: nenhuma contagem muda). Uma "deslocação" gravável, atribuível
e com estado seria uma decisão maior (quem a cria, quem a executa, o que fecha
o trabalho) que ninguém pediu; o plano dá já o valor pretendido — ver tudo o que
há a fazer numa saída — sem antecipar esse modelo.

**API.** `POST /api/map/trip-plan` (`map.view`), mesmo corpo que a otimização:
só `{kind, id}` de cada paragem, nunca coordenadas. Devolve a rota otimizada
(idêntica à de D-065) e, por instalação, `jobs`, mais `summary` e `visibility`.
O cálculo da rota foi extraído para `compute_route`, partilhado pelos dois
endpoints, por isso **não podem divergir** (testado).

**Permissões por secção.** Cada secção respeita a permissão que já a protege e é
`null` quando o utilizador não a tem — **nunca uma lista vazia**, que diria "não
há nada": tarefas (`task.view_all`/`task.view_own`), pendências
(`project_issue.view`), material (`inventory.view`), visitas (`calendar.view`).
Os totais do resumo seguem a mesma regra. O âmbito das paragens é o do mapa
(`visible_projects_query`); uma paragem alheia dá a mesma mensagem segura e não
revela o nome.

**Desempenho.** Número de queries fixo, independente do número de paragens
(tarefas, pendências, saldos no local e visitas de todas as instalações de uma
vez, reaproveitando os carregadores agregados do mapa). O teste de contagem
apanhou primeiro um "N+1" que **era ruído do próprio teste** — ler `p.id` de
instâncias expiradas por um `commit` dentro da janela de contagem; a pilha desse
SELECT não passava por nenhum código de `app/`. O teste passou a construir os
pedidos antes de contar.

**UI.** No cartão "Rota externa", **Planear deslocação** abre o plano: resumo
(km, poupança, totais), e por paragem tarefas, pendências, material e visita;
uma secção sem permissão diz "Sem permissão para ver…", nunca "nenhuma". **Abrir
rota** usa a ordem do servidor e **Copiar resumo** gera um texto para partilhar
(função pura `buildTripSummaryText`, testada). As distâncias continuam a ser em
linha reta e o modal diz-o.

**Testes.** +14 backend (`test_trip_plan.py`: conteúdo por paragem, totais,
consistência com a otimização, cada permissão isolada, âmbito, validações
herdadas, só leitura, queries limitadas) — 479 no total (+2 skipped). +10
Vitest (4 do resumo em texto, 6 de UI) — 134. Validado no browser contra o seed
real: 4 paragens, 308 km, com o trabalho de cada instalação.

**Por fazer na Fase F:** fornecedores no mapa com pedido de material (o pedido
de material ainda não existe como fluxo).

## D-067 — Mapa operacional, Fase F (6/n): fornecedores com pedido de material

Última funcionalidade da Fase F. O `MaterialRequest` existia desde a Fase 0 (com
os estados e as permissões `material_request.create/approve/adjudicate`
definidas em `catalog.py`), mas sem endpoints, regras nem UI. Foi pedida sem eu
ter as respostas às perguntas que tinha levantado (estados, quem aprova, envio);
**decidi da forma mais conservadora e deixo tudo explícito abaixo, para poder ser
contestado** — as decisões de negócio estão em `OPEN_QUESTIONS.md` (perguntas 35 a 38).

**Máquina de estados, aplicada só no servidor.** `rascunho → pedido_enviado →
orcamento_recebido → aprovado → adjudicado`, mais `cancelado`. `record_quote` também
é válida em `orcamento_recebido` (corrigir preços antes de aprovar). Um estado
terminal (`adjudicado`, `cancelado`) não permite nada. `enviado_financeiro` e
`pago` continuam no modelo mas **sem transição**: dependem da integração
Financial, por decidir. O cliente nunca decide uma transição: a resposta traz
`allowed_actions` (estado ∩ permissões ∩ âmbito do projeto) e a UI só mostra
essas — a regra existe num único sítio.

**Quem faz o quê** (mantém `catalog.py`, sem permissões novas):
- **PM** (`material_request.create`): cria e edita **rascunhos dos seus
  projetos** (mesma regra de escrita de projeto que reservar/consumir material)
  e cancela o seu próprio rascunho. **Não envia, nem aprova, nem adjudica.**
- **Chefe de Operações / Administrador**: `send`, `record_quote` e `approve`
  exigem `material_request.approve`; `adjudicate` exige `material_request.adjudicate`
  (não implicada pela anterior — testado). Cancelar um pedido já enviado exige
  `approve` e um **motivo obrigatório**.
- Ver pedidos exige `inventory.view` e o projeto dentro do âmbito do utilizador;
  um pedido de um projeto alheio dá **404** (nunca 403), sem revelar que existe.

**O sistema nunca envia email (D-010 mantém-se).** "Marcar como enviado" regista
que uma pessoa autorizada aprovou o envio e o fez **fora do sistema**; a UI avisa
explicitamente. `GET /api/material-requests/{id}/email-draft` devolve **texto**
(para, assunto, corpo) para essa pessoa rever e copiar: determinístico, sem IA, sem
preços, e **não escreve nenhum ficheiro** (testado: a pasta de saída do adapter
Graph fica inalterada). O adapter de email não é usado — ligá-lo é da Fase do Graph.

**Adjudicação sempre por ação humana** (regra herdada do plano): só existe pelo
endpoint `actions`, com `material_request.adjudicate`, e ninguém a pode
desfazer neste momento (a UI avisa). Editar um pedido nunca muda o estado
(`extra="forbid"`, testado).

**Orçamento = preços introduzidos à mão**, por linha, e tem de cobrir **todas** as
linhas com valores positivos (uma linha em falta, negativa, repetida ou de outro
pedido recusa tudo, sem gravar nada). Sem anexo do documento do fornecedor (a
biblioteca documental é outra fase). O total é `null` enquanto houver linhas sem
preço — nunca um total parcial.

**Precisão do dinheiro — um erro apanhado a verificar.** A UI revelou que um
preço de 4.325 €/un ficava 4.33 sem aviso: `unit_price` era `Numeric(12,2)`
(D-018) e materiais custam frações de cêntimo. Passou a `Numeric(14,4)` e um
preço com **mais de 4 casas é recusado com mensagem** (nunca arredondado em
silêncio). Os **totais** continuam a 2 casas e o total de cada linha usa a
**mesma** regra (`ROUND_HALF_UP`) que o total do pedido, num único ponto
(`line_total`) — a primeira versão arredondava as linhas em half-even e o total
em half-up (10.82 vs 10.83), e os testes apanharam-no.

**Ordem das linhas estável — outro erro real apanhado.** Ordenava-se por
`created_at`, com resolução de 1 s em SQLite: linhas do mesmo pedido criadas no
mesmo segundo saíam por UUID aleatório (um teste falhava só na suite completa).
Coluna `position`; a lista vai por email, por isso a ordem tem de ser a introduzida.

**Auditoria.** `material_request_history` (append-only, sem `updated_at`): cada
passo guarda quem, quando, de que estado para qual, e a nota. `changed_at` é
escrito em Python (microssegundos), não por `server_default`. Tentativas
recusadas (transição inválida, sem permissão) não deixam rasto no histórico.

**O que NÃO faz** (deliberado): não cria `CostLine` nem custo ao adjudicar, não
gera movimentos de inventário (uma adjudicação não é uma entrada de stock), não
liga ao Financial, não anexa orçamentos. Cada um destes é uma decisão própria.

**Migração `01366c322464`**: tabela nova + `material_request_items.position` +
`unit_price` a 4 casas. Colunas novas com `server_default` só para linhas
existentes (que não há), removido a seguir; round-trip testado de raiz.

**UI.** No detalhe de um fornecedor no mapa: lista dos pedidos com estado e
**Pedir material** (só com `material_request.create`). O detalhe do pedido mostra
linhas, total, o rascunho do email (copiar), o histórico e as ações do servidor,
cada uma com o seu passo de confirmação (enviar avisa que o sistema não envia;
orçamento pede o preço de todas as linhas; adjudicar avisa que é irreversível).

**Testes.** +38 backend (`test_material_requests.py`): estados e transições
inválidas, cada permissão, âmbito, PM vs Chefe, total em `Decimal`, precisão dos
preços, ordem das linhas, email sem escrita, histórico, queries limitadas — 517
no total (+2 skipped), corrida três vezes sem falhas. +20 Vitest — 154; uma
verificação de mutação confirmou que os testes apanham "mostrar todas as ações".
Validado no browser com dois utilizadores: o PM cria o rascunho (só vê
"Cancelar pedido"); o Chefe envia, regista o orçamento, aprova e adjudica, com o
histórico a mostrar quem fez cada passo.

**Fase F concluída.** Ficam por decidir/fazer, fora do âmbito: integração com o
Financial (`enviado_financeiro`/`pago`), custos, anexos de orçamentos, e envio
real por Microsoft Graph.

## D-068 — Vulnerabilidades do frontend: `react-router-dom` 7 e `vitest` 5, Node 22

**Decisão:** `react-router-dom` passou de 6.30 para 7.18.4 e `vitest` de 3.2 para
5.0.1, o que fecha as 4 vulnerabilidades moderadas que restavam
(`GHSA-wrjc-x8rr-h8h6`, `GHSA-337j-9hxr-rhxg`, `GHSA-82fw-gwwq-j7x9`):
`npm audit` passa a 0.

**Consequências:**
- As flags `future={{ v7_startTransition, v7_relativeSplatPath }}` do
  `BrowserRouter`/`MemoryRouter` deixaram de existir (na v7 são o comportamento
  por omissão) e foram removidas de `main.tsx` e `test/render.tsx`. Nenhuma
  outra mudança de código foi precisa.
- O `vitest` 5 exige Node ≥ 22.12; CI (`ci.yml`) e as duas imagens Docker do
  frontend passaram de Node 20 para 22 (o Node 20 já está em fim de vida).
- Verificado: `tsc`, 154 testes Vitest, `vite build`.


## D-069 — Estado do ciclo de vida do projeto (PR 1 do plano de tarefas/estados/calendário/fornecedores)

**Decisão:** cada projeto tem um estado próprio, `Project.lifecycle_status`, com
seis valores: `on_hold_cliente` (On hold pelo cliente), `preparacao`,
`construcao`, `construido`, `entregue_cliente`, `certificado_final`. A lista
vive num só sítio (`app/services/project_lifecycle.py`) e a UI lê-a de
`GET /api/projects/lifecycle-statuses` — nunca a duplica.

**Fonte de verdade (D1 do plano):** o **Op_PM**. `clickup_status_mirror`
continua a ser só um espelho e serve apenas para inicializar o estado. Quando a
Fase 8 (ClickUp real) chegar, decide-se a sincronização.

**Nome:** o estado derivado das tarefas (`Project.status`:
nao_iniciado/em_curso/concluido) mantém-se, mas na UI passa a chamar-se
"Tarefas"; "Estado do projeto" é este novo campo.

**Estado inicial (migração `7c1e4a9d2b30` e importação):**
- Valores conhecidos do estado ClickUp do legado mapeiam-se diretamente (sem
  distinguir maiúsculas nem acentos).
- "vendido" e o estado vazio no legado ficam em **On hold pelo cliente** (D2,
  decisão explícita). Na migração, "vazio" só conta para projetos vindos do
  legado (`project_external_ids.source_system = 'legacy_json'`); qualquer outro
  projeto sem estado ClickUp fica sem estado.
- Um valor desconhecido nunca é adivinhado: fica **sem estado** e aparece
  como tal na lista.
- Reimportar um projeto já existente **nunca sobrescreve** um estado já
  atribuído (só preenche se estiver vazio); o espelho do ClickUp continua a
  acompanhar o export.

**Alterar o estado (D6 do plano):** `PATCH /api/projects/{id}/status`, com a
permissão nova `project.change_status` (Administrador e Chefe de Operações em
todos os projetos visíveis; PM só nos próprios — o âmbito vem da visibilidade
do projeto, sem uma segunda regra). Fora do âmbito → **404**; sem permissão →
403. As transições são **livres** (também para trás e para/de "On hold"); só
há um **aviso**, nunca um bloqueio, quando a mudança salta estados da sequência
normal (Preparação → Construção → Construído → Entregue → Certificado). Cada
mudança grava uma entrada em `project_history` (quem, quando, de/para, nota);
repetir o estado atual não faz nada.

**Filtros:** `GET /api/projects?lifecycle_status=…` (repetível, valida os
códigos), chips de multisseleção na lista de projetos, e um filtro no mapa
(`MapProjectRead.lifecycle_status`).

**Bases já existentes:** a permissão nova chega com o catálogo
(`seed_catalog`/`provision_staging`, idempotentes e só aditivos — o mesmo
caminho das permissões anteriores). Depois de atualizar, corre-se
`python -m app.cli.provision_staging` (staging) ou `seed_catalog` (local), senão
ninguém consegue alterar estados (recebe 403).

**Verificado:** 545 testes de backend (28 novos) e 160 Vitest, `tsc` e build;
migração para cima e para baixo; contra a base local com os 295 projetos reais,
as contagens por estado batem certo com o export (212 / 50 / 17 / 5 / 4 e 7 em
On hold = 5 + as 2 exceções).

**Fora do âmbito deste PR:** instalador e equipas, datas da obra e calendário
(PR 3 e 4), fornecedores (PR 2), processo por projeto (PR 5 e 6).


## D-070 — Fornecedores: página própria, vários tipos de material e carregamento inicial (PR 2 do plano)

**Decisão:** os fornecedores ganham uma página (`/suppliers`) e um modelo de dados
à medida do que a Solcor precisa de consultar: **nome, tipos de material
(vários), telefone, email e localização** (morada, com coordenadas opcionais
que o mapa já usa). Acrescentam-se também o **site** e umas **notas** (outros
contactos, lojas).

**Dados (migração `a3f5d81c9e42`):**
- `suppliers.phone`, `website`, `notes` (novos). `contact` passa a ser a
  **pessoa de contacto**; o telefone tem campo próprio.
- Tipos de material: tabela `supplier_material_types` + associação
  `supplier_material_type_links` (D7: um fornecedor tem vários tipos). Um tipo é
  identificado pelo nome sem maiúsculas nem acentos (`name_key`), por isso
  "Inversores" e "inversores" são o mesmo. Tipos novos criam-se ao guardar um
  fornecedor, sem passar por uma lista fechada.
- O `category` antigo (um só tipo em texto) passa a tipo de material dos
  fornecedores que o tinham; o campo mantém-se (nada se perde).

**API:** as rotas de fornecedores saíram de `routes_map.py` para
`routes_suppliers.py` (mesmos caminhos): `GET /api/suppliers` com `q`,
`material_type` e `is_active`; `GET /api/suppliers/material-types` (com o número
de fornecedores ativos de cada tipo); `GET/POST/PATCH`. A pesquisa ignora
maiúsculas e acentos ("betao" encontra "Betão"). Validação numa só camada
(email, telefone, site, coordenadas). Nome duplicado (sem distinguir maiúsculas
nem acentos) → 409. Um fornecedor **nunca se apaga** — desativa-se (há pedidos de
material ligados). O mapa e os pedidos de material continuam a usar os mesmos
endpoints, agora com os campos novos.

**Permissões (D9):** `supplier.view` (novo) para Chefe de Operações e PM — quem
já vê o inventário e os pedidos de material; ver a lista continua permitido a
quem tem `map.view` (compatibilidade: já a via pelo mapa). Editar continua a ser
`supplier.manage`.

**Lista inicial (D8):** `python -m app.cli.load_suppliers --file <json> [--dry-run]`.
É informação comercial da Solcor, por isso **o ficheiro fica fora do
repositório** e o comando recusa-se a ler um que o Git apanharia. Idempotente
pelo nome: cria os novos; nos existentes só preenche campos vazios e acrescenta
tipos em falta — nunca sobrescreve edições feitas na app nem reativa um
fornecedor desativado. Cada entrada passa pela validação da API; uma inválida é
reportada e saltada.

**Bases já existentes:** a permissão `supplier.view` chega com o catálogo
(`provision_staging` em staging, `seed_catalog` em local), como as anteriores.

**Interface:** tabela com pesquisa, filtro por tipo e por situação (ativos por
omissão), ligações `tel:`/`mailto:`/site e "Ver no mapa" quando há coordenadas;
criar/editar num diálogo com os tipos como etiquetas (sugestões dos já
existentes), validação imediata e mensagens de erro legíveis (o cliente HTTP
passou a formatar as listas de erros de validação do FastAPI).

**Fora do âmbito:** geocodificar moradas (o mapa só mostra fornecedores com
coordenadas), histórico de alterações de fornecedores, paginação (a lista tem
dezenas de entradas), importação a partir de Excel.

**Verificado:** 579 testes de backend e 172 Vitest, `tsc` e build; migração para
cima e para baixo. Contra a base local: 16 fornecedores carregados, segunda
corrida sem alterações; pesquisa e filtro por tipo conferidos.


## D-071 — Instaladores com equipas e datas da obra (PR 3 do plano)

**Decisão:** uma obra passa a ter um **instalador** (subempreiteiro), opcionalmente
uma das **equipas** desse instalador, e uma janela de datas (**início e fim da
obra**). É a base do calendário de obras (PR 4).

**Instalador como entidade (D3):** `installers` (+ `name_key`, sem maiúsculas nem
acentos, único) e `installer_teams` (instalador, nome, **chefe de equipa**,
telefone do chefe, ativa). O chefe é uma pessoa **externa** à Solcor: só nome e
telefone, sem `Person` nem login. `projects.installer_id` e
`projects.installer_team_id` ligam a obra; uma **chave estrangeira composta**
`(installer_id, installer_team_id) → installer_teams(installer_id, id)` garante na
base de dados que a equipa é do instalador, e uma restrição `CHECK` impede uma
equipa sem instalador. Nada se apaga: desativa-se.

**Regras do plano de obra** (`PATCH /api/projects/{id}/work-plan`, permissão
`project.plan_work` — Administrador e Chefe em todos os projetos visíveis, PM só
nos próprios; fora do âmbito → 404):
- a equipa tem de pertencer ao instalador e estar ativa (ao atribuir; uma equipa
  entretanto desativada mantém-se numa obra que já a tinha);
- mudar de instalador sem indicar equipa **limpa** a equipa; retirar o instalador
  retira a equipa;
- o fim da obra nunca é anterior ao início (também contra a data já gravada);
- cada campo alterado grava uma entrada em `project_history` (quem, quando,
  de/para); não alterar nada não grava nada.
Gerir instaladores e equipas: `installer.manage` (Administrador e Chefe). Ver:
quem vê projetos.

**Datas da obra (D4):** `work_start_date` / `work_end_date` são **campos
explícitos e editáveis**. O legado não tem data de obra: `startDate` é o dia 1 do
processo. As datas iniciais são **estimadas** pelo modelo do processo — dia útil
**41 a 49** desde o arranque (só fins de semana são não úteis; o `shift` do
export existe em 2 dos 295 projetos, por isso não conta) — e ficam marcadas
`work_dates_estimated = true`. **Nos projetos ainda ativos estas datas já
passaram: refletem o modelo, não a realidade.** Editar as datas, ou **confirmá-las**
sem as alterar (`work_dates_estimated=false`), põe o marcador a falso; a
confirmação fica no histórico. Os ~31 projetos não concluídos têm de ser
revistos à mão.

**Importação do legado:** o `subcontractor` do export (que nunca era lido)
passa a criar/encontrar o instalador pelo nome normalizado ("  Instalador  A " e
"instalador a" são o mesmo); vazio → sem instalador. **O legado não diz a
equipa**: todas as obras ficam "sem equipa" até serem atribuídas. Reimportar
**nunca sobrescreve** um instalador nem datas já atribuídos (o Op_PM manda, como
no estado do projeto, D-069); o rollback de uma promoção repõe o vazio.

**Migração `c8d2e4f6a1b7`:** cria as tabelas, acrescenta as colunas e
restrições a `projects`, preenche as datas estimadas de todos os projetos com
`start_date` e converte o texto livre `project_licensing_data.installer` (quando
existe) em instalador — o texto antigo mantém-se.

**Carga de instaladores e equipas:**
`python -m app.cli.load_installers --file <json> [--dry-run]`. Os nomes dos
chefes são dados pessoais de pessoas externas, por isso **o ficheiro fica fora
do repositório** e o comando recusa um que o Git apanharia. Idempotente; só
preenche campos vazios (nunca sobrescreve edições nem reativa).

**Interface:** cartão "Obra" no detalhe do projeto (instalador, equipa com o
chefe, datas, aviso de "Datas estimadas") com diálogo "Editar plano"; página
`/installers` (menu de administração) para gerir instaladores,
equipas, chefes e telefones; o instalador/equipa aparece na lista de projetos.

**Bases já existentes:** as permissões `project.plan_work` e `installer.manage`
chegam com o catálogo (`provision_staging` / `seed_catalog`).

**Fora do âmbito:** o calendário de obras (PR 4), filtrar a lista de projetos por
instalador, geolocalização de equipas.

**Verificado:** 613 testes de backend (o teste da chave estrangeira composta fica saltado em
SQLite, que não impõe chaves estrangeiras — corre no PostgreSQL do CI) e 186
Vitest, `tsc` e build; migração para cima e para baixo. Contra a base local
com os 295 projetos: 239 com instalador (= 295 − 56 sem, como no export), com
contagens por instalador iguais às do export (79 / 73 / 50 / 18 / 9 / 5 / 2 / 2 / 1);
estados dos projetos intactos; 294 com janela estimada.


## D-072 — Calendário de obras por instalador e equipa (PR 4 do plano)

**Decisão:** página `/works` ("Calendário de obras"): as obras ao longo do tempo,
agrupadas por **instalador** e, dentro de cada um, por **equipa**, com filtros por
**PM** e por **estado da obra**. Fecha o plano de tarefas/estados/calendário/
fornecedores (PR 1 a 4; o processo por projeto, PR 5 e 6, fica para depois).

**API:** `GET /api/works/calendar?from&to[&pm_person_id][&lifecycle_status…]
[&installer_id][&team_id]` devolve as obras cuja janela (`work_start_date`–
`work_end_date`, inclusive) intersecta `from`–`to`, com instalador, equipa, PM,
estado e se as datas são estimadas; mais os projetos **por planear** e um resumo.
Só projetos **ativos** e **visíveis** (`visible_projects_query`): o Administrador e
o Chefe veem tudo, um PM só as suas obras — o calendário nunca alarga o âmbito.
Qualquer papel que veja projetos pode consultar; janela máxima de 800 dias;
`from` > `to` → 422; estado inválido → 400. Uma ida à base para as obras da
janela e outra para as por planear (número de queries testado, sem N+1).

**Conflito (o "extra barato" do plano):** a **mesma equipa** com duas obras
sobrepostas. Regras, todas com testes:
- as datas são inclusivas: partilhar um dia é sobrepor; a obra que começa no dia
  seguinte não;
- só conta entre obras em **preparação** ou **construção** — as acabadas ou em
  espera não ocupam a equipa, e as datas estimadas das obras antigas gerariam
  conflitos falsos;
- equipas diferentes do mesmo instalador não entram em conflito, nem obras sem
  equipa;
- calcula-se sobre todas as obras visíveis da janela **antes** dos filtros de PM/
  estado/instalador, para um filtro não esconder que a obra do outro PM a sobrepõe.
  (Consequência: um PM só vê conflitos com as obras que também vê.)

**Por planear:** projetos ativos em preparação, construção ou em espera (ou sem
estado) a que falta uma das datas da obra (limite de 200 na lista; o total vem no
resumo). Obras já concluídas não aparecem.

**Interface:** linha do tempo com uma linha por instalador (cabeçalho) e por equipa
(mais "Sem equipa" e "Sem instalador"); barras posicionadas pelas datas, coloridas
pelo estado da obra; **obras em simultâneo ficam em faixas separadas**; barras
**tracejadas** = datas estimadas; contorno **vermelho** com aviso = conflito;
linha de "hoje"; cada barra é uma ligação para o projeto e tem uma descrição por
extenso (`aria-label`) — a informação não depende só da cor. Escalas
**Semanas** (10 semanas, −2/+8), **Meses** (10 meses, −3/+6, o valor por omissão de
D10) e **Trimestres** (19 meses, −6/+12); períodos anterior/seguinte e "Hoje".
Filtros: PM, instalador, equipa (depende do instalador), estados (vários) e "Mostrar
equipas sem obras". **Todo o estado vive no URL** (escala, período, filtros): a vista
é partilhável e sobrevive a um refresh; valores inválidos no URL são ignorados.
Os instaladores/equipas sem obras no período escondem-se por omissão.

**Lógica pura testada à parte** (`utils/worksTimeline.ts`): datas em UTC (a mudança
de hora nunca desloca um dia), janelas, geometria e corte das barras, faixas, linhas
e marcas do eixo. Esta bateria apanhou um erro real: a janela de "Meses" tinha 9
meses em vez de 10.

**Limitações conhecidas:** as datas atuais dos projetos importados são **estimadas**
(D-071) e o legado não diz a equipa, por isso o calendário real só fica útil depois
de os projetos em curso terem equipa e datas confirmadas. Sem arrastar-e-largar
nem edição no próprio calendário (o plano de obra edita-se no detalhe do projeto).

**Verificado:** 627 testes de backend (14 novos) e 218 Vitest (32 novos), `tsc` e
build. Contra a base local com os 295 projetos: a janela por omissão devolve 31
obras (todas estimadas), 24 delas sem instalador (os projetos recentes não têm
subempreiteiro no legado) e 1 por planear; testado no browser (escalas, filtros,
URL, título do separador).


## D-073 — Processo do projeto: catálogo, responsável por regra e separador "Processo" (PR 5 do plano)

**Decisão:** cada projeto mostra o processo da Solcor — 6 fases, 18 etapas, 77
subtarefas — com o **responsável resolvido para esse projeto**, os prazos calculados
a partir do arranque e o progresso. É a "Fase 3" do `PLAN.md` (o modelo já existia
desde a Fase 0, sem API nem UI).

**O texto do processo não entra no repositório** (é interno da Solcor e o repositório
é público). `scripts/extract_process_from_legacy.py` lê o `solcor-gestao.html` (só
avalia os literais `PHASES`/`STAGES`, com Node) e escreve um JSON **fora do Git**;
`python -m app.cli.load_process --file <json> [--delegations <json>] [--dry-run]` carrega-o.
Ambos recusam um caminho que o Git apanharia. O código, o seed e os testes usam um
**processo sintético com a mesma forma** (`backend/app/migration/synthetic_process.json`, dentro do pacote para seguir na imagem Docker da demonstração:
mesmas fases, responsáveis, dependências, dias e nº de subtarefas; textos genéricos).

**Sem nomes de pessoas no repositório:** as chaves de responsável do carregador são
neutras (`comercial`, `sales_support`, `chefe_departamento`, `pm`, `suporte`, `instalador`,
`chefe_equipa`). Os rótulos do legado que são **nomes de pessoas** traduzem-se com um
mapeamento **local, fora do Git** (`--responsible-map` do extrator); um rótulo sem tradução é
um erro que os lista. `scripts/check_no_personal_names.py --names-file <json local>` procura
uma lista de nomes (também local) nos ficheiros versionados e sai com erro se encontrar algum —
para correr antes de cada PR. A substituição de nomes só limpa o estado atual: o histórico do
Git e as mensagens de commit já publicadas mantêm o que lá estava.

**Catálogo:** carga **idempotente por `code`** e sem apagar; valida o ficheiro inteiro
antes de escrever (responsável ou fase desconhecidos, dependências, contactos, dias…),
por isso uma carga nunca fica a meio. Códigos: etapa `etapa-NN`, subtarefa
`etapa-NN.<índice a partir de 0>` — **iguais às chaves do `done` do legado** (`"2.0"` é
a 1.ª subtarefa da etapa 2; verificado no código do legado, `subKey`), o que deixa a
migração do progresso (PR 6) direta. Migração `e5b1c9d3a7f2`: `workflow_stages` ganha
`contact_day`, `contact_kind`, `note`, `responsible_rule` e `responsible_label`; nova
tabela `support_delegations`.

**Responsável por regra (D5):** `WorkflowStage.responsible_rule`, resolvida por projeto:
- `pm` → o PM do projeto;
- `support_delegate` (as etapas da pessoa de Suporte no legado) → a pessoa de **suporte
  delegada** para o PM do projeto; sem delegação, o próprio PM. Hoje: PM A e PM B → a
  pessoa de Suporte; PM C e os outros → eles próprios;
- `installer` (VM) → o instalador da obra; `team_leader` (CE) → o **chefe da equipa
  atribuída**; `role` (Comercial, Sales Support, chefe do departamento) → o papel, com o nome de
  quem o tem quando há.
Um dado em falta (sem PM, instalador, equipa ou chefe) aparece como **"por atribuir"**,
nunca inventado. As delegações são **dados** (`support_delegations`, sincronizadas de
um ficheiro local e autoritativas): mudar a regra é mudar linhas, não código.

**Prazos e estado:** `start_date` do projeto + os dias úteis da etapa (o mesmo cálculo do
legado e da janela da obra, D-071). Estado da etapa: `done` (todas as subtarefas feitas —
o mesmo critério do legado), `overdue` (o fim planeado já passou), `active`, `upcoming`,
`no_date`. Os pontos de contacto (12 etapas) têm dia, tipo (`contacto`/`update`), nota e
o seu próprio "feito" — não contam como subtarefa.

**API:** `GET /api/projects/{id}/process`; `PATCH …/process/subtasks/{id}` e
`…/process/stages/{id}/contact` (`{"done": bool}`). Ver: quem vê o projeto (404 fora do
âmbito). Marcar: permissão nova `workflow.update_progress` (Administrador e Chefe em
todos os projetos visíveis; PM só nos próprios), 403 sem ela. Cada alteração grava uma
entrada em `project_history` (`processo:etapa-NN.i`, quem, quando); repetir o mesmo valor
não faz nada; a resposta devolve o processo atualizado. Queries limitadas (sem N+1).

**Interface:** separador "Processo" no detalhe do projeto: progresso global, fases
coloridas, etapas recolhíveis (abertas por omissão as que estão em curso ou em atraso)
com estado, responsável, datas, contacto e a lista de subtarefas com quem marcou e quando.
Só se pode marcar se o servidor o permitir (`can_update`).

**Em aberto (perguntas para o PR 6 / para si):**
1. **A etapa "cartão M2M e seguro RC"** também é da pessoa de Suporte no legado e foi tratada como as
   outras (delegada). Confirma? Foi dito "licenciamentos e projetos eletrotécnicos".
2. **A pessoa de Suporte consegue ver/marcar os projetos do PM A e do PM B?** Hoje o âmbito de
   visibilidade é "todos" ou "os próprios como PM"; uma pessoa de suporte só os veria se o seu
   papel tiver `project.view_all`. Depende do papel que ela tem no Op_PM.
3. `workflow_progress_percent` (barra da lista de projetos) continua a vir das 5 tarefas
   padrão; passa a vir deste processo **no PR 6**, quando o progresso do legado (`done`)
   estiver migrado — antes disso seria 0 % em todos.
4. O legado permite deslocar etapas por projeto (`shift`); só 2 dos 295 projetos o usam e não
   está modelado — decide-se no PR 6.

**Verificado:** 672 testes de backend (45 novos) e 230 Vitest (12 novos), `tsc` e build;
migração para cima e para baixo. Contra a base local: processo real carregado (6/18/77) e
recarregado sem alterações; num projeto do PM A as etapas de suporte vão para a pessoa de Suporte
(delegado), num do PM C para o próprio PM C; marcar/desmarcar testado no browser.

**Âmbito do Suporte de Operações:** as permissões compostas são aditivas; o histórico de dados é filtrado por tipo; calendário, pessoas e instaladores respeitam o âmbito delegado. `/api/people` devolve, fora dos perfis globais de gestão, apenas a pessoa própria, PMs e responsáveis de tarefas dos projetos visíveis, sem email; inventário mantém o catálogo global mas filtra movimentos/localizações ao âmbito de projetos visíveis e conserva o stock central sem projeto.


## D-074 — Progresso do legado migrado e progresso vindo do processo (PR 6 do plano)

**Decisão:** o progresso que a equipa já registou no legado (`done` e `contactsDone`, 245 dos
295 projetos) passa para o Op_PM, e a barra de progresso dos projetos passa a vir do
**processo** (subtarefas feitas ÷ total do catálogo) em vez das 5 tarefas padrão.

**Correspondência sem tabelas intermédias:** as chaves do legado são `<etapa>.<índice a partir
de 0>` (`"2.0"` = 1.ª subtarefa da etapa 2) e `c<etapa>` (ponto de contacto). Os códigos do
catálogo (D-073) foram escolhidos para coincidir: `etapa-02.0`, `etapa-02`. O `done` não tem
"marcador de etapa": uma etapa está concluída quando todas as suas subtarefas estão feitas
(`stageDone` do legado) — o mesmo critério da aplicação.

**Importação** (`python -m app.cli.import_legacy_progress --file <export> [--dry-run]
[--actor-email …]`, `app/services/legacy_progress.py`). Como os outros comandos de migração,
recusa um ficheiro que o Git apanharia e `APP_ENV=production` (passa primeiro por staging).
Regras, todas com testes:
- só se importa o que é **verdadeiro** (os 6 `false` do legado são o mesmo que "por fazer");
- **nunca sobrescreve** progresso que já exista no Op_PM — marcado na aplicação (mesmo que
  depois desmarcado) ou já importado. O Op_PM manda; repetir a importação não cria nada;
- o importado fica com `source="legacy"`, **sem data nem autor** — o legado não os guarda — e a
  interface mostra "importado do legado" em vez de inventar (migração `a9c3e7f1b5d2`: coluna
  `source`, `ui` por omissão);
- chaves sem correspondência no catálogo são **listadas, nunca escondidas**; projetos do export
  que não existem no Op_PM (por `ProjectExternalId`, nunca por nome) são contados e listados;
- um registo de histórico por projeto (`processo:importado`, `import_legacy`), não um por
  subtarefa;
- **não** se importam `commissionedAt` (33 projetos; a data de comissionamento não tem
  correspondente) nem `shift` (2 projetos; deslocamento de etapas por projeto, não modelado): são
  contados no resumo.

**Barra de progresso:** `workflow_progress_percent` (lista e detalhe) = subtarefas feitas ÷
total do catálogo, calculado **em bloco** para a lista (2 queries, sem N+1, testado). Sem
catálogo carregado mantém-se o cálculo antigo (as tarefas padrão). O estado derivado
"Tarefas" (não iniciado/em curso/concluído) não muda.

**Equivalência verificada com a lógica do próprio legado** (não só com testes sintéticos): o
`STAGES` e o `stageDone`/`stageCount`/percentagem do `solcor-gestao.html` foram avaliados em
Node sobre o export real e comparados, projeto a projeto, com o que a aplicação mostra
(subtarefas feitas, etapas concluídas, feitas por etapa, contactos, percentagem na lista e no
processo).

**Fica de fora / para decidir:**
1. Os projetos **sem `done` no legado** (50, quase todos já entregues ou certificados) mostram
   as suas etapas como "em atraso" no separador Processo, porque nada foi marcado e as datas já
   passaram. É verdade pelas datas, mas ruidoso; se incomodar, esconde-se o atraso nos estados
   "Entregue" e "Certificado final".
2. "Etapas em atraso" e "a fazer agora" no **painel** (a fase opcional da feature 1): não
   feito. As tarefas por projeto existem agora, mas calcular o atraso de todos os projetos no
   painel pede uma consulta em bloco própria.
3. `commissionedAt` e `shift` (acima).

**Verificado:** ver o resumo do PR. Contra a base local: 18 155 subtarefas e 2 792 contactos
importados, 0 chaves sem correspondência, repetição sem alterações.


## D-075 — Projetos entregues ao cliente: sem atraso e etapas concluídas por regra

**Contexto:** o D-074 deixou 50 projetos ativos sem progresso no legado, 34 deles já
**entregues ao cliente** (mais 16 entregues com progresso parcial). No separador Processo
mostravam as etapas "em atraso". Um projeto entregue já passou por toda a obra: só lhe falta a
**inspeção final e o certificado final** (etapa 18). O atraso era falta de registo, não
trabalho pendente. Confirmado nos dados: nos entregues com progresso, o que fica por fazer é
exatamente a etapa 18 (às vezes também a 17).

**1. Sem atraso nos entregues e certificados** (`app/services/process.py`): num projeto em
`entregue_cliente` ou `certificado_final`, uma etapa por fazer aparece como **"Por concluir"**
(`pending`), nunca "em atraso"; os contactos por fazer também deixam de contar como atrasados e o
resumo mostra 0 etapas e 0 contactos em atraso. As datas planeadas continuam visíveis. Nos outros
estados (preparação, construção, on hold, sem estado) nada muda, e voltar um projeto atrás no
estado traz o atraso de volta.

**2. Concluir as etapas dos entregues por regra** (`python -m app.cli.close_delivered_stages
[--dry-run] [--actor-email …] [--except-stage etapa-18]`, `app/services/process_rules.py`):
conclui as subtarefas e os pontos de contacto de todas as etapas **exceto a 18** nos projetos
ativos em `entregue_cliente`. Garantias, todas com testes:
- só projetos **ativos** e **entregues**; nunca outros estados;
- **nunca sobrescreve**: o que já está feito (na aplicação ou importado do legado) fica como
  está, e uma subtarefa que alguém **desmarcou na aplicação** continua por fazer;
- o que a regra conclui fica com `source="inferred"`, **sem data nem autor**, e a interface diz
  "concluída por regra (projeto entregue)"; um registo de histórico por projeto
  (`processo:concluído por regra`, origem `rule`);
- idempotente; a etapa excecionada (e o seu ponto de contacto) nunca é tocada; uma etapa
  desconhecida em `--except-stage` é um erro; recusa `APP_ENV=production` e um catálogo por
  carregar.
É uma **limpeza pontual**, não uma regra permanente: um projeto que passe a "Entregue ao cliente"
daqui em diante não conclui etapas sozinho (decide-se se isso é desejável).

**3. Duplicado do legado (projeto 298):** o legado tinha dois projetos para o mesmo cliente — o
`298`, em Preparação com o PM certo e datas, e outro sem número, em On hold, sem data de início e
com outro PM. Ficou o `298`; o outro foi **desativado** pela API (nunca apagado), com o histórico
registado. Uma reimportação não o reativa (a importação não escreve `is_active`).

**Verificado:** 717 testes de backend (21 novos) e 233 Vitest; `tsc` e build. Contra a base local:
50 projetos entregues, 44 alterados (2 521 subtarefas e 389 contactos concluídos por regra), os 6
restantes já estavam completos; repetição sem alterações. Um projeto entregue passou de 0 % a
95 % (73 de 77), com 17 etapas concluídas e a 18 "Por concluir", sem atraso; 294 projetos ativos.

## D-076 — A lista de projetos abre nos projetos em curso

**Contexto.** 262 dos 295 projetos estão entregues ou certificados e escondiam o trabalho do dia a dia.

**Decisão.** A lista abre filtrada pelo estado *em curso* = On hold pelo cliente, Preparação, Construção e Construído (constante `IN_PROGRESS_LIFECYCLE` em `frontend/src/utils/projectFilters.ts`, fácil de alterar). O estado vive no URL: sem `estado` = em curso; `?estado=todos` = tudo; `estado=a&estado=b` = esses estados. Um dropdown com caixas de seleção "Estado do projeto" (atalhos Em curso e Todos + um por estado) altera-o; "Limpar filtros" volta à omissão. Os cartões do painel que contam "todos os projetos" apontam a `?estado=todos` para os números coincidirem.

**Consequências.** Só frontend; sem alterações à API. Projetos sem estado ficam fora da vista por omissão (aparecem em "Todos").

## D-077 — Ordem da lista de projetos: por estado e, dentro dele, cronológica

**Decisão.** A lista (`GET /api/projects`) ordena por estado (On hold, Preparação, Construção, Construído, Entregue, Certificado, sem estado) e, dentro de cada estado, por ordem cronológica de entrada no programa (mais antigo primeiro), com desempate pela data de ligação (`upac_connection_date_raw`, ISO) e depois pelo nome. Nova coluna `projects.entered_at`: projetos novos ficam com o momento da criação; os do legado com a data de início (a do ClickUp), porque o export não traz outra data de criação. A migração `b4d8f2a6c1e3` preenche os existentes (data de início, ou a criação do registo se faltar).

**Consequências.** `entered_at` não é editável nem exposto na API. Se surgir a data de criação real do ClickUp, basta reescrever esta coluna.

## D-078 — Catálogo de inventário e stock inicial append-only

**Decisão.** O catálogo de artigos e localizações é gerido pela permissão
`inventory.manage_catalog`, provisionada pela migração `8a1d3f4c6b90`. Existe
exatamente uma localização central ativa; alterações ao catálogo geram histórico
de auditoria na mesma transação. O stock inicial é registado como movimento
append-only e aceita replay idempotente através da chave e do fingerprint
canónico do pedido.

**Consequências.** A localização central é resolvida no servidor e não pode ser
duplicada ou removida sem manter o invariante. Replays com a mesma chave e
pedido divergente devolvem conflito; referências entretanto inativas continuam
a permitir o replay já existente.

**Verificado.** No snapshot final desta fase: SQLite 738 testes de backend passaram e 2 foram ignorados; PostgreSQL 16 passou 737 e ignorou 3 (2 avisos em ambos). O frontend passou 244 testes Vitest em 27 ficheiros; `tsc` e `vite build` concluíram com sucesso. As migrações passaram `upgrade head` → `downgrade -1` → `upgrade head`; lint e diff-check concluíram com sucesso. A execução PostgreSQL cobriu a suite, mas os três testes de concorrência específicos continuam marcados como incompatíveis com o fixture SQLite e não têm equivalente concorrente PostgreSQL neste snapshot.

## D-079 — Uso no telemóvel: barra inferior, tabelas em cartões, instalável

**Decisão.** Otimização simples, sem reescrever páginas: abaixo de 760 px aparece uma barra inferior (Painel, Projetos, Tarefas, Agenda + "Mais", que abre o menu completo; respeita permissões); todas as `.table` passam a cartões só com CSS (o `Layout` copia o nome da coluna para `data-label` com um `MutationObserver`); botões/inputs com ≥ 44 px e inputs a 16 px (sem zoom no iOS); modais em ecrã inteiro com rodapé fixo; planeamento um dia por linha; listas e badges quebram linha. `manifest.webmanifest` + ícones permitem "Adicionar ao ecrã principal" (sem service worker / offline).

**Consequências.** Só frontend; sem API nem migração. Desktop inalterado.

## D-080 — Férias com aprovação do Chefe de Operações

**Decisão.** Só `ferias` exige aprovação quando o criador não tem `absence.approve`.
`baixa_medica` e `outro` ficam aprovadas ao criar. O Chefe de Operações e o
Administrador têm `absence.approve`; férias criadas por esses perfis ficam
aprovadas de imediato e registam o criador e o momento da decisão.

**Estados e auditoria.** `absences.status` passou a `pendente`, `aprovada`,
`rejeitada` ou `cancelada`, com `decided_by_person_id`, `decided_at` e
`decision_note`. Aprovar/rejeitar só parte de `pendente`; rejeitar exige nota;
rejeitada e cancelada são finais. Cancelar uma pendente ou aprovada é permitido
ao próprio (com `absence.manage_own`) ou a quem tem `absence.manage_all`, e as
datas continuam imutáveis — para mudar datas cancela-se e cria-se um pedido novo.
O cancelamento é auditado separadamente em `cancelled_by_person_id` e
`cancelled_at`: cancelar uma ausência aprovada nunca substitui quem a aprovou nem
`decided_at`; a API expõe também `cancelled_by_display_name`.
O PATCH genérico só aceita `note`; as transições usam endpoints explícitos.

**Avisos e painel.** Quem aprova vê todas as ausências e recebe, sem bloqueio,
os projetos ativos em Preparação/Construção e as outras ausências pendentes ou
aprovadas que intersectam a janela. O painel conta pedidos pendentes apenas para
quem tem `absence.approve`; pendentes nunca contam como pessoas ausentes.
Não há email nesta fase: a interface mostra contador, filtro "Por aprovar",
ações de aprovar/rejeitar com nota e estados pendentes/rejeitados no calendário.

**Migração:** `d1a7f3c9e2b4` acrescenta os campos de decisão com `batch_alter_table`.
Estados antigos válidos são preservados; no downgrade, `pendente` e `rejeitada`
passam a `cancelada` antes de remover as colunas, porque não existem no esquema
anterior.

**Verificado:** os testes alvo de backend passaram (36 testes); `tsc` e
Vitest de `src/pages` passaram (127 testes); migração para cima, para baixo e
para cima novamente. Testes cobrem as transições por papel, a nota obrigatória,
o contador do painel, a exclusão de pendentes das ausências atuais, os avisos
de obras, os botões condicionados por `can_*` e a preservação da auditoria ao
cancelar uma ausência aprovada ou pendente.

## D-081 — Trocar/atribuir o PM diretamente na lista e no detalhe do projeto

**Decisão.** Novo componente `PmInlineSelect` mostra um dropdown com as
pessoas disponíveis sempre que o servidor indica, via `project.editable_fields`
(D-028), que o utilizador pode editar `pm_person_id` — hoje quem tem
`project.edit_all` (Chefe de Operações, Administrador). Quem não tem essa
permissão continua a ver só o nome do PM (ou "Sem PM"), sem controlo nenhum —
a regra de autorização é sempre a mesma de `can_edit_project`, nunca uma
segunda verificação no cliente. Integrado em `ProjectsList` (coluna PM) e
`ProjectDetail` (cabeçalho), substituindo o Avatar/Badge estático que lá
estava quando a edição é permitida.

**Sem migração.** Só frontend (componente novo) + reutilização do
`PATCH /api/projects/{id}` já existente — `pm_person_id` já fazia parte de
`ProjectUpdate` e da allowlist administrativa (`ADMIN_ONLY_PROJECT_FIELDS`),
não foi preciso tocar em permissões, modelo ou rotas.

**Verificado:** 3 testes novos de `PmInlineSelect` (controlo oculto sem
permissão; grava e atualiza ao escolher; lista as pessoas corretamente);
suite completa do worktree com pytest (720 passed, 2 skipped), migração
up/down/up, lint, Vitest (241 passed) e build, todos verdes; `tsc --noEmit`
e Vitest (277 passed, 31 ficheiros) repetidos no principal depois de aplicar
o patch, para confirmar que não há conflito com o WIP já presente.

## D-082 — `notes` nulo nos dados satélite já não dá 500

`ProjectInstallationData.notes` (e `ProjectLicensingData.notes`) são NOT NULL, mas os schemas de update aceitam `null` para limpar o campo; o `PATCH /installation-data` com `notes: null` rebentava com `IntegrityError` (500). `_upsert` passa a converter `null` em `""` em qualquer coluna NOT NULL. Fora de âmbito: `database is locked` esporádico em rajadas de gravações no SQLite (deadlock leitura→escrita; WAL não resolve e altera o procedimento de backup) — por tratar à parte.

Verificado: teste de regressão `test_null_notes_is_stored_as_empty_string_not_500` (vermelho antes, verde depois).

## D-083 — Demo explicitamente sinalizada quando contém dados reais

Quando `DEMO_MODE=true`, `DEMO_REAL_DATA` (por omissão `false`) permite declarar que a
fonte da demonstração contém dados reais. O backend só expõe `demo_real_data` em `/health`
quando o modo demo está efetivamente ativo; o frontend troca o aviso de dados sintéticos por
`Ambiente de demonstração — contém dados reais de clientes. Não partilhar fora da equipa.` e
a página de estado mostra `Ativo (contém dados reais)`. Não se alterou o `docker-compose` nem
se fez deploy; a proteção depende de configuração explícita e o estado é visível para evitar
partilha acidental.

## D-084 — Importador de notas: pessoas de contacto mapeadas

O export v11 lista várias "Pessoas de contacto no local"; antes ficavam como campo desconhecido. Passam a ser extraídas (`contactos`): a primeira é o contacto principal do projeto, as restantes vão para as notas. Sem alteração de esquema nem migração.

Verificado: testes `test_v11_multiple_contact_people_*` e `test_contactos_payload_is_validated_as_hostile_input`; export real v11 extraído e validado (contacto principal preenchido, "Pessoas de contacto" já não aparece como campo desconhecido).

## D-085 — Estados finais do ciclo de vida classificam a instalação como concluída

**Decisão.** Um projeto com `lifecycle_status` igual a `entregue_cliente`
(Entregue ao cliente) ou `certificado_final` (Certificado final) tem o estado
derivado `concluido`, mesmo quando a checklist de tarefas está incompleta.
A regra é centralizada em `COMPLETED_LIFECYCLE_STATUSES` e aplicada ao resumo
partilhado por lista/detalhe de projetos, mapa e portefólio.

Isto altera apenas a **classificação derivada**. Não marca tarefas como feitas,
não altera o progresso real do workflow/processo, e preserva a próxima tarefa,
contagem de atrasos e aviso de fotos calculados a partir das tarefas. Também não
cria datas: os indicadores históricos de instalações/ potência continuam a
contar apenas tarefas de comissionamento concluídas com `completed_at` dentro
do período; mudar o estado do ciclo de vida não inventa um evento histórico.

**Verificado.** Testes de regressão em `backend/tests/test_project_task_summary.py`,
`backend/tests/test_map_api.py` e `backend/tests/test_performance_api.py` cobrem
os dois estados finais, a preservação dos indicadores de trabalho e a ausência
de alteração nas métricas históricas baseadas em datas.

## D-086 — SQLite: WAL, `BEGIN IMMEDIATE` nas escritas e leituras sem lock de escrita

Rajadas de pedidos ler→escrever (ex. marcar várias subtarefas) falhavam com `database is locked`
mesmo com `timeout=30`: uma transação diferida que lê e depois tenta escrever sobre um snapshot
antigo falha de imediato, sem esperar. Reproduzido com 12 threads × 20 operações: 52 de 240 falhavam
no motor anterior. Passa a aplicar-se **só em SQLite** (PostgreSQL inalterado): `journal_mode=WAL`,
`synchronous=NORMAL`, `busy_timeout` igual ao timeout de ligação, e `BEGIN IMMEDIATE` por omissão —
os escritores esperam em fila. Pedidos `GET/HEAD/OPTIONS` (`get_db`) usam `BEGIN` normal
(`sqlite_read_only`), por isso leitores concorrem com o escritor. Medido: 240/240 sem erros e
contador final correto.

Consequências operacionais: a BD passa a ter `-wal` e `-shm` ao lado; **copiar só o ficheiro `.db`
(`docker cp`, `shutil.copy2`) pode perder dados**. Backups têm de usar a API de backup do SQLite
(`scripts/op_pm_backup.sh`, fora do repo). Os 3 testes que copiavam o ficheiro passam a usar
`sqlite3.Connection.backup`. A fixture `db_session` mantém a transação exterior em `BEGIN`
diferido para não segurar o lock de escrita durante todo o teste.

Verificado: `tests/test_sqlite_concurrency.py` (3 testes; 2 falham contra o `db.py` anterior);
suite SQLite 914 passed / 2 skipped; PostgreSQL 913 passed / 3 skipped; concorrência repetida 5×
sem falhas. Ainda não validado em produção (instância Tailscale não alterada).

## D-088 — Metas anuais não inferem o ano a partir do estado atual

A classificação derivada do portefólio continua a considerar
`entregue_cliente` e `certificado_final` como `concluido`, mas esse estado atual
não contém uma data de entrega/conclusão fiável. Por isso, não pode ser usado
para contar todas essas instalações na meta do ano selecionado: isso colocaria
instalações antigas no ano corrente.

As metas dependentes de período voltam a contar apenas projetos com tarefa de
comissionamento concluída (`status == "done"`) e `completed_at` dentro do
período. O estado final do ciclo de vida só será incluído numa meta temporal
quando existir uma fonte de verdade para a respetiva data de entrega ou
certificação. Datas de importação, `updated_at`, `entered_at` ou histórico de
migração não são substitutos válidos.

Esta decisão supersedes a tentativa D-087 de incluir todos os estados finais sem
filtro temporal, que foi revertida por sobrecontar instalações fora do ano.

## D-089 — Modo escuro: tokens, preferência local e seletor (PR1)

Contexto: foi aprovado o plano de modo escuro em quatro PRs. O PR1 estabelece
tokens, preferência local, bootstrap anterior ao React e seletores acessíveis,
sem declarar a cobertura visual completa da aplicação.

Decisão:
- D-X1: `system` é a preferência por omissão; `light` e `dark` são escolhas explícitas.
- D-X2: guardar apenas a preferência em `localStorage`, sob `op_pm_theme_v1`, por navegador/dispositivo, sem sincronização por conta.
- D-X3: manter os tiles e a configuração atual do mapa inalterados; qualquer tema dos tiles exige proposta posterior.
- D-X4: manter relatório/preview destinados ao cliente e impressão claros; configuração e histórico podem acompanhar o tema da plataforma.

Consequências:
- PR2 (superfícies e cores hardcoded), PR3 (relatórios, impressão e PWA) e PR4 (mapa e visualizações operacionais) continuam pendentes.
- O par claro `--violet`/`--violet-soft` mede 4.4819:1. Os tokens claros não são alterados no PR1; a allowlist de teste tem piso de 4.4:1 e o ajuste fica pendente do PR2.
- A política CSP efetiva não foi verificada. O bootstrap inline não relaxa a CSP; a compatibilidade no ambiente publicado continua UNKNOWN.

Verificado:
- Vitest: 37 ficheiros aprovados; 316 testes aprovados, 0 falhados.
- `npx tsc --noEmit -p .`: exit 0.
- `npm run lint`: exit 0.
- `npm run build`: exit 0; Vite transformou 253 módulos.

PR2 — superfícies e cores fixas:
- `--violet` claro passou de `#7c58b8` para `#7b57b7`: o par `violet`/`violet-soft` sobe de 4.48:1 para 4.55:1; a exceção do teste de contraste foi removida.
- Cores literais em `app.css` fora dos blocos de tokens: 70 → 0 cromáticas; restam 15 ocorrências de `transparent`/`currentColor`, permitidas explicitamente em `appCssColorInventory.test.ts`, que falha perante qualquer literal novo.
- `ImportNotes.tsx` usa `--brand`, `--border` e `--brand-soft` em vez de fallbacks inexistentes.
- Leaflet em tema escuro: popups, controlos de zoom/camadas e atribuição seguem os tokens. Tiles e marcadores inalterados (marcadores no PR4).

Verificado (PR1+PR2, Hermes, 2026-10-07):
- Vitest: 38 ficheiros; 317 testes aprovados, 0 falhados.
- `npx tsc --noEmit -p .`, `npm run lint`, `npm run build`, `git diff --check`: exit 0.

PR3 — relatórios e impressão:
- A pré-visualização do relatório é analisada como documento HTML e recebe o estilo claro através de nós DOM; o HTML da resposta não é interpolado num bloco de estilo nem alterado para envio. O iframe continua com `sandbox=""`, sem permissões adicionais; o teste confirma conteúdo sintético, `color-scheme: light` e ausência de atualização/envio.
- Em impressão, `:root[data-theme="dark"]` redefine os tokens de superfície, texto, bordas, marca e estados semânticos para a paleta clara; `--bg` resolve para a superfície branca. O teste compara os valores efetivos com os tokens claros e verifica a regra dentro de `@media print`.
- Sidebar, topbar, navegação, seletor, backdrop e skip-link são ocultados; altura/overflow e paginação de tabelas, cartões e preview deixam de ter cortes artificiais.
- O teste existente de `applyTheme("dark")` confirma a atualização da meta `theme-color`; `theme.ts`, `index.html` e o manifest estático não precisaram de alteração. Ícones/splash permanecem estáticos de marca.
- Não foi feita validação visual de browser nem paginação real; fica para a validação browser do Hermes. Alterações de cor feitas por clientes de email externos permanecem fora de controlo.

Verificado (PR3, execução local, 2026-10-07):
- Vitest local (`./node_modules/.bin/vitest run`): 39 ficheiros; 319 testes aprovados, 0 falhados. `npm exec -- vitest run` foi bloqueado pelo scanner de segurança por consulta de threat intelligence incompleta; não foi contornada aprovação.
- `npm run lint`: exit 0 (`tsc --noEmit`).
- `npm run build`: exit 0; Vite transformou 253 módulos.
- `git diff --check`: exit 0 após a atualização desta entrada.

PR4 — mapa e cores de fase:
- Marcadores/clusters usam classes e tokens, preservando categorias, contagem e pior atenção; tema não recria a instância Leaflet, nem altera tiles/provider.
- Cores de fase validadas como hex são usadas apenas num swatch secundário, com texto em tokens legíveis e fallback seguro.
- Inventário global TSX de produção: 3 linhas com hex/rgb, todas no documento de preview intencionalmente claro (ClientReport.tsx). Nenhuma cor fixa restante no mapa.
- Timeline, planeamento e metas já usam tokens nas superfícies/tons relevantes; não se alteraram drag/resize ou cálculos.
- Verificação independente: Vitest 39 ficheiros, 330/330 testes; tipos, lint, build e diff-check exit 0. Clusters sintéticos renderizados em browser nos dois temas; páginas autenticadas e interações completas NÃO verificadas visualmente.

## D-090 — Fornecedores: contactos múltiplos e ligação ao mapa

Contexto: um fornecedor pode ter contactos de pessoas/departamentos distintos, cada um com telefone/email, e uma ligação própria para a localização no mapa. Os campos gerais de contacto existentes mantêm-se para compatibilidade; a migração espelha os valores legados na lista nova sem os apagar.

Decisão: acrescentar `supplier_contacts` (nome, departamento opcional, telefone, email e ordem) e `suppliers.maps_url`. A API aceita a lista `contacts`; lista omitida num PATCH não altera contactos, lista enviada substitui a anterior, lista vazia limpa e `null` é rejeitado para não ser confundido com omissão. A pesquisa inclui nome, departamento e email dos contactos. O formulário permite editar/remover contactos e a página apresenta telefone/email clicáveis e a ligação ao mapa. O carregador JSON valida e cria contactos novos, acrescenta contactos ausentes sem sobrescrever os existentes e preenche `maps_url` vazio.

Dados de teste são sintéticos (`example.invalid` e placeholders telefónicos); dados reais de fornecedores/contactos ficam fora do Git. A migração `d7a2c5e9b3f1` sucede `a7c1e5d9f3b2`, cria uma linha `Geral` quando só existem telefone/email legados e o downgrade remove apenas a tabela e coluna criadas nesta revisão.

Verificado no snapshot local reconciliado (não publicado):
- Migração SQLite e PostgreSQL: `upgrade head` → `downgrade -1` → `upgrade head`, exits 0; Alembic tem um único head `d7a2c5e9b3f1`.
- SQLite completo: 928 testes aprovados, 2 skipped, 2 warnings; PostgreSQL focado em fornecedores/migração: 43 aprovados, 1 warning.
- PostgreSQL completo: 926 aprovados, 3 skipped, 1 falha preexistente fora de fornecedores em `test_ingest_staging_cli.py::test_dry_run_combines_with_only_ids_for_a_pilot_preview`; não é declarado gate verde.
- Vitest: 39 ficheiros, 332 testes aprovados; `npm run lint` (TypeScript), build e `git diff --check`: exit 0.
- A validação inclui o WIP preexistente do principal, incluindo D-089/modo escuro; isso não significa aprovação nem publicação desse WIP. Produção permanece inalterada.

## D-091 — Afectações de equipas: conflitos apenas no âmbito visível e lock canónico da obra

As afectações de equipas continuam ligadas à obra, instalador e equipa, com datas e
histórico append-only. A vista de equipas não pode revelar a existência de uma obra
fora do âmbito do utilizador através de `conflict`, nomes ou identidades: primeiro
filtra as afectações visíveis e só depois calcula conflitos entre essas linhas. Uma
obra oculta pode manter a equipa como `ocupada_noutra_obra`, sem expor a sua
identidade nem transformar a linha visível em conflito.

A criação e alteração de uma afectação adquirem o lock da linha canónica de
`Project` (`FOR UPDATE`) e refrescam o objecto ORM antes de validar a sobreposição.
Assim, concorrentes usam a mesma ordem de lock e só uma grava a janela sobreposta;
a outra recebe erro de domínio. A relação usa a cascata da BD sem autoflush
intermédio ao remover uma obra. A migração `e8b2c4d6f0a1` sucede
`d7a2c5e9b3f1`; não há nomes reais nos dados de teste.

**Verificado no snapshot integrado (não publicado):**
- Correções TEAM-001/CONCURRENCY-001 propagadas por preimagem exacta: conflito
  visível apenas entre afectações visíveis; `Project FOR UPDATE` + refresh e
  correcção ORM de `passive_deletes` cobertos por regressões.
- SQLite e PostgreSQL frescos: `upgrade head` → `downgrade -1` → `upgrade head`,
  exits 0; um único head `d4e6f8a1b2c3` no pacote integrado.
- Backend completo: SQLite 953 passed, 3 skipped, 2 warnings; PostgreSQL
  953 passed, 3 skipped, 2 warnings.
- Frontend completo: 42 ficheiros, 348 testes; TypeScript/lint, build e
  `git diff --check`, exit 0.
- Sem deploy, restart, commit, push, merge ou alteração da produção.

## D-092 — Anulação auditável de movimentos e quantidades com precisão por unidade

Uma anulação de inventário é um movimento compensatório append-only ligado ao
movimento original; o original permanece imutável, cada movimento só pode ser
anulado uma vez e a linha compensatória conserva actor, data, motivo/referência e
ligação ao original. O servidor valida âmbito e capability, bloqueia saldos
reservados/consumidos/físicos/no local negativos, serializa a verificação (lock
`FOR UPDATE` em PostgreSQL e lock de escrita + refresh em SQLite) e rejeita
quantidades com mais precisão do que `Numeric(14,3)`. A migração
`d4e6f8a1b2c3` sucede `e8b2c4d6f0a1` e provisiona apenas as permissões de
anulação que criou.

Na UI, o helper de quantidades é unit-aware: unidades contadas mostram inteiros
sem zeros decimais, enquanto unidades fraccionárias preservam a precisão recebida.
O mesmo helper é usado no stock central, necessidades, movimentos, pedidos e
planos de deslocação; não arredonda silenciosamente dados fraccionários inválidos.

**Verificado no snapshot integrado (não publicado):**
- Backend de anulação: regressões de imutabilidade, auditoria, permissões,
  precisão, saldos e corrida SQLite; migrações SQLite/PostgreSQL up/down/up,
  exits 0.
- Backend completo: SQLite 953 passed, 3 skipped, 2 warnings; PostgreSQL
  953 passed, 3 skipped, 2 warnings.
- Frontend completo: 42 ficheiros, 348 testes; TypeScript/lint, build e
  `git diff --check`, exit 0.
- A documentação D-090/D-091/D-092 conserva o WIP D-089 actual do principal;
  o snapshot é integrado local e não publicado.

## D-093 — Projetos agrupados por estado de ciclo de vida

**Proveniência e requisito.** Decisão tomada a partir das imagens fornecidas pelo
utilizador em 15-10-2026. As imagens orientam a apresentação da lista por estado
de ciclo de vida; não se copiam nomes, identificadores ou qualquer outro dado
privado para documentação, fixtures ou exemplos.

**Decisão.** A lista de projetos apresenta o resultado já filtrado pelo servidor
em grupos de estado. A ordem e os rótulos dos grupos vêm do catálogo de estados;
a ordem dos projetos dentro de cada grupo é a ordem cronológica/API já recebida,
sem uma ordenação frontend concorrente. Um estado `null`, ausente ou desconhecido
fica visível num grupo único e explícito **Sem estado**, em vez de desaparecer ou
ser convertido num estado inventado. Os grupos podem ser recolhidos/expandidos
individualmente e em conjunto, com `aria-expanded` e contagem acessível.

**Âmbito e consequências.** Esta decisão é frontend/read-only: agrupar não altera
projetos, estados, permissões, filtros, métricas nem o contrato de escrita. O
servidor continua a ser a fonte de verdade para visibilidade, catálogo e estado;
o cliente só compõe a apresentação e mantém os filtros existentes.

## D-094 — Planeamento: preferências, participantes e ligação ao Processo

**Proveniência e requisito.** Decisão tomada a partir das imagens fornecidas pelo
utilizador em 15-10-2026, sem nomes privados. O Planeamento deve guardar a vista
por utilizador, mostrar categorias e todos os participantes, e ligar eventos ao
Processo sem duplicar tarefas nem permitir edição acidental do Processo.

**Decisão de contrato.**
- As preferências são por `User`, nunca globais nem partilhadas pelo browser:
  `view` é `month|week|list` e `hide_weekends` é booleano. O catálogo de
  categorias vem do servidor; não há tabela local concorrente de labels/cores.
- Participantes são uma relação N:N (`assigned_to_person_ids` e os nomes seguros
  devolvidos pelo servidor). O `assigned_to_person_id` legado mantém-se para
  compatibilidade e representa o primeiro participante quando aplicável; a UI
  não inventa emails, fotografias ou pessoas fora do âmbito.
- Eventos manuais podem referenciar `process_stage_id` e/ou
  `process_subtask_id`, mantendo a escolha de tarefas normais separada. As
  projeções têm `source=process`, `source_id` determinístico e
  `can_manage=false`: são **read-only**, mostram origem, categoria,
  responsáveis e deep-link para o Processo, sem criar/editar Tasks, datas ou
  progresso do Processo. Eventos manuais têm `source=manual`; o merge deduplica
  apenas a chave exata do contrato e preserva ocorrências com datas diferentes.
- A convenção explícita de instantes é UTC. Valores com offset são normalizados
  para UTC; datetimes sem offset continuam aceites apenas por compatibilidade
  histórica e são interpretados segundo a convenção UTC, nunca como hora local
  do browser ou Europe/Lisbon. As respostas devolvem offset conhecido. No
  SQLite, onde `DateTime(timezone=True)` perde o `tzinfo` no carregamento, o
  serializer re-hidrata os valores persistidos em UTC como UTC antes do
  readback.

**Esquema e falhas.** A migração `f5a7c9d1e3b2` sucede `d4e6f8a1b2c3` e cria
`planning_preferences`, `calendar_event_assignees` e os campos de categoria/
Processo em `calendar_events`; o downgrade regressa a `d4e6f8a1b2c3` e o
upgrade seguinte reaplica o backfill sem duplicar participantes. Falhas de
esquema/BD no backend devolvem `503` sanitizado, não são tratadas como ausência
de dados. O frontend pode manter a vista mensal por omissão quando a leitura da
preferência falha, mas mostra erro e retry; se o `PATCH` falhar, mantém o
calendário utilizável e mostra retry. Fallback e retry são visíveis: não há
rollback silencioso nem falsa confirmação de que a preferência foi guardada.

**Evidência backend prévia do snapshot (não repetida neste marco frontend).**
Os logs reais registam o foco de planeamento/API com 11 testes aprovados, a suite
SQLite com 984 aprovados e 6 ignorados, e PostgreSQL com 987 aprovados e 3
ignorados, além do round-trip Alembic `upgrade head → downgrade
d4e6f8a1b2c3 → upgrade head` com head final `f5a7c9d1e3b2`. Estes números não
representam uma nova execução desta pequena correção de markup; produção não foi
alterada.

**Evidência frontend deste marco.** A regressão da vista de lista exige uma só
ação interativa por evento, confirma que o DOM não contém botão aninhado e
verifica abertura do detalhe por clique e por Enter; os 14 testes de
`Planning.test.tsx`, incluindo edição/reagendamento, permanecem no contrato.
- Focado: 1 ficheiro, 14 testes aprovados, exit 0 (`ui-markup-focused.log`).
- Vitest frontend completo: 43 ficheiros, 363 testes aprovados, exit 0
  (`ui-markup-full-vitest.log`).
- `npm run lint`/TypeScript e `git diff --check`: exit 0
  (`ui-markup-lint.log`; diff-check executado no snapshot final).
- `npm run build`: exit 0, 259 módulos transformados; mantém apenas o aviso
  advisory existente de chunk Vite acima de 500 kB (`ui-markup-build.log`).

## D-095 — Calendário de obras: vista guardada, grelha diária e detalhe sobreposto

**Origem e âmbito.** Continuação autorizada do feedback do calendário de obras. Esta fase permite guardar a vista e os filtros por utilizador, ler os dias do mês com precisão, fechar seletores com clique exterior/Escape e editar um projeto sem perder o calendário. Sugestões adicionais de flexibilidade ficam para aprovação de uma fase seguinte.

**Decisões.**
- A nova escala `month_days` representa o mês real, incluindo anos bissextos, e mantém as escalas anteriores. As datas da obra continuam date-only; arrastar/redimensionar não pode alterar o dia por efeito do fuso horário. Afetações mantêm as restrições de edição existentes.
- `GET/PATCH /api/me/works-preferences` guarda preferências do utilizador autenticado em `works_calendar_preferences`, separadas das preferências do Planeamento. O URL explícito continua prioritário e partilhável; o período absoluto não é guardado como preferência para não reabrir meses antigos inadvertidamente.
- Preferências são validadas atomicamente, sem alargar permissões de projetos, pessoas, instaladores ou equipas. Falhas de leitura/escrita são apresentadas com erro/retry, nunca como falsa confirmação de gravação.
- O detalhe sobreposto reutiliza o detalhe existente do projeto e as respetivas permissões. Fechar o overlay restaura a localização e a vista do calendário; cliques modificados e supressão de clique após arrasto mantêm a semântica normal dos links.
- A migração `a9d4f6c2e8b1` sucede `f5a7c9d1e3b2`; o downgrade remove apenas a tabela de preferências desta fase.

**Verificação.** A aceitação exige testes de preferências e isolamento por conta, migração SQLite/PostgreSQL, regressões de datas/arrasto, seletores/overlay e suites integradas. O relatório final do snapshot e o readback de publicação são produzidos separadamente; esta decisão, por si só, não declara publicação nem autoriza a fase seguinte.

## D-096 — Banco de Horas: ledger inteiro, cálculo Excel e importação XLSX controlada

**Âmbito.** Backend local do Banco de Horas aprovado em 15/10/2026. O domínio
reutiliza `Person`, mantém o histórico append-only e separa a implantação do
código da importação/publicação de dados reais.

**Decisões.**
- Os lançamentos persistem segundos inteiros, com horários locais como minutos
  desde a meia-noite. Segunda–quinta usa referência 09:00–18:30, sexta
  09:00–14:00 e a ramificação de almoço aprovada; sábado calcula o tempo
  líquido ×1,5; domingo exige modo manual com motivo. Valores negativos são
  válidos e nunca há dedução automática por ausências.
- Uma correção/anulação é sempre uma linha compensatória ligada por
  `reversal_of_id`; o original não é editado/apagado. Pessoa canónica, alvo,
  auditoria e alteração são tratados na mesma transação.
- `administrador`/`chefe_operacoes` recebem `view_all/manage_all`; outras roles
  existentes recebem `view_own`. A migração provisiona capabilities com tabela
  de tracking, não toca `user_roles` e o downgrade remove só grants próprios.
- O contrato HTTP é `/api/time-bank` e usa DTOs estritos: inteiros de
  `*_seconds`/`*_minute`, booleanos reais, extras proibidos, paginação bounded,
  escopo por `ctx.user.person_id` e erros sanitizados.
- O importador aceita XLSX até 5 MiB, limita o ZIP/XML, recusa relações
  externas, não avalia fórmulas e guarda apenas staging JSON sanitizado. O
  fluxo é preview → resolução humana explícita de cada `source_label` → apply.
  Idempotência usa `sha256 + parser_version` e `source_key`; lotes aplicados
  são imutáveis.

**Verificado neste snapshot.** Testes focados de cálculo: 7 aprovados. API
ledger/permissões/reversão: 5 aprovados. Parser sintético: 2 aprovados. Fluxo
preview/resolução/apply/replay sintético: 1 aprovado. O parser foi exercitado
localmente contra a cópia privada autorizada do XLSX e observou 194 lançamentos
diários, 2 saldos transitados referenciados, 15 linhas com horários em falta e
1 weekday divergente; nenhum dado do workbook foi escrito no Git. Suite
integrada completa e PostgreSQL permanecem gates separados; não houve
publicação, restart, commit, push ou alteração da produção.

## D-097 — Colaborador de instalador: consulta delimitada por associação ativa

**Âmbito.** Acesso de consulta aos projetos alocados ao instalador, respetivas obras/equipas e inventário por projeto, além do Banco de Horas próprio. Não concede acesso global, custos, stock central, diretórios de pessoas nem mutações operacionais.

**Decisões.**
- A associação ativa `Person → Installer`, mantida em dados e auditada, delimita a query canónica: instalador legado do projeto ou afetação de equipa do mesmo instalador. Filtros e UUIDs enviados pelo cliente apenas restringem esse conjunto. Papéis preexistentes continuam aditivos; a provisão da conta restrita recusa papéis amplos inesperados em vez de os remover em silêncio.
- O papel `instalador_colaborador` usa capabilities específicas e `time_bank.view_own`, não reutiliza permissões globais para tornar a interface funcional. A migração `d9e1f3a5b7c2` sucede `c8f0a2b4d6e1` e não cria utilizadores reais.
- Um projeto conjunto não autoriza divulgar equipas estrangeiras, contactos de líderes, notas privadas, autores ou referências de filtros de outros instaladores. A redacção atua sobre DTOs/copias e nunca altera o ORM ou os dados persistidos.
- Planeamento genérico e dashboard de staff ficam fora deste canal. O catálogo de pessoas é próprio; calendário de obras, equipas e inventário usam leituras scoped. Todas as mutações operacionais do canal restrito são recusadas antes de lookup, sem distinguir recursos estrangeiros existentes de UUIDs desconhecidos. Os contratos dos papéis de staff permanecem intactos.
- Revogar uma associação ao instalador retira acesso aos dados dessa empresa, mas não remove a capability independente de uma conta ativa consultar o próprio Banco de Horas. Desativar o utilizador impede a autenticação. Dados de Banco de Horas de terceiros e mutações continuam proibidos sem capability explícita.
- Criar o utilizador na aplicação não cria uma conta, mailbox ou convite Microsoft. O login real depende do fluxo Entra existente e exige verificação própria; nenhuma password, OID ou identidade externa é inventada.

**Verificação.** A aceitação exige matriz A/B com projeto conjunto, leituras e UUIDs fora do âmbito, igualdade de recusas de escrita, revogação, redacção sem efeitos persistidos e controlo dos papéis antigos. Exige também migração com preservação do Banco de Horas, suites SQLite/PostgreSQL, browser dos cinco módulos e validação mobile. Relatórios, hashes e readback da publicação/provisão são artefactos separados: esta decisão não declara conta criada, revisão aprovada ou publicação concluída.

## D-098 — Lista de Projetos: configuração pessoal completa e vistas com ownership por conta

A lista de Projetos passa a guardar a apresentação por `User`, separada das
preferências e vistas do Calendário de obras. `project_list_preferences` tem uma
linha por conta e guarda uma configuração JSON completa; `project_list_views`
guarda configurações nomeadas, com `is_active` para remoção lógica. A migração
`e2f4a6c8b0d1` sucede `d9e1f3a5b7c2` e o downgrade remove apenas estas estruturas.

A configuração valida no servidor as colunas permitidas (com `project` sempre
primeira), ordenação, filtros, datas, limites e tipos estritos. O serviço
canónico reutiliza `visible_projects_query`: um PM só pode persistir um filtro
que alcance dentro do seu âmbito. Se esse PM deixar de ser visível, a resposta
redige `filters.pm` numa cópia, sem mutar o JSON ORM. Os endpoints recusam o
canal externo readonly puro; papéis combinados continuam aditivos.

Os quatro contratos são `GET/PUT /api/me/project-list-preferences` e
`GET/POST/PATCH/DELETE /api/me/project-list-views[/{id}]`. Ownership é aplicado
na query `(user_id, id)`, pelo que UUID inexistente e alheio devolvem o mesmo
`404`; nomes ativos duplicados devolvem `409`, payloads inválidos `422` e
falhas de base de dados são sanitizadas como `503`. A unicidade ativa é também
uma barreira no índice parcial da base de dados.

A implementação desta decisão foi executada com testes focados e round-trip de
migração SQLite. A execução PostgreSQL isolada e a revisão integrada permanecem
gates separados deste marco; não houve publicação, restart, commit, push,
deploy ou alteração de dados reais.

## D-099 — Lista de Tarefas: configuração pessoal e vistas com âmbito de Tarefas

A lista de Tarefas guarda `task_list_preferences` por `User` e vistas nomeadas
em `task_list_views`, com remoção lógica (`is_active`). A configuração integral
usa as seis colunas base (`task`, `project`, `assignee`, `priority`, `due_date`,
`status`), permite `category`/`created_at`, ordenação e os modos `lista`/`kanban`.
O servidor rejeita tipos, `null`, colunas repetidas/desconhecidas, referências
UUID inválidas, estados/prioridades fora do catálogo e filtros estrangeiros.

A API pessoal é `GET/PUT /api/me/task-list-preferences` e
`GET/POST/PATCH/DELETE /api/me/task-list-views[/{id}]`. Ownership é aplicado
na query `(user_id, id)`, pelo que uma vista inexistente, removida ou de outra
conta devolve `404` uniforme. Nomes activos duplicados devolvem `409`, payloads
inválidos `422` e falhas de base de dados `503` sanitizado. A unicidade activa
é também protegida por um índice parcial.

As referências de `project_id` e `assigned_to_person_id` são verificadas
através da consulta autorizada de Tarefas, nunca por um catálogo global. GET
redige referências que deixaram de estar no âmbito numa cópia, sem mutar o JSON
persistido. O canal externo readonly puro é recusado; papéis combinados mantêm
as capacidades aditivas. A criação inicial da preferência bloqueia o `User` e
relê a preferência para que duas sessões PostgreSQL obtenham `200, 200` e uma
só linha; a corrida de nomes obtém `201, 409`.

A migração `f3b5d7e9a1c2` sucede `e2f4a6c8b0d1`; o downgrade remove apenas estas
estruturas. A implementação backend foi mantida separada do frontend e não
altera tarefas, histórico, permissões/grants ou dados existentes.

A aceitação deste marco exige os testes focados SQLite/PostgreSQL, round-trip
Alembic up/down/up nos dois motores, ownership/validação/redacção/soft-delete
e as corridas PostgreSQL. Não houve publicação, restart, commit, push, deploy
ou alteração da produção.

## D-100 — Estudos de dimensionamento de cabos ligados ao projeto

O dimensionamento AC vive em `cable_designs`, com revisões de conteúdo
append-only e histórico curto transacional em `cable_design_history`. Só a
revisão corrente em rascunho ou análise pode ser guardada; uma revisão aprovada
é imutável e uma alteração posterior começa numa nova revisão. A aprovação usa
a mesma capability de edição, exige `unresolved_circuits == 0` e regista ator e
data. O `version` do estudo protege todas as mutações com `expected_version`.

O âmbito é sempre o do projeto: leitura usa `can_view_project` e edição,
aprovação ou desativação usa `can_edit_project`, além das capabilities
`cable_design.view`/`cable_design.edit`. A ausência de capability dá `403`
antes do lookup; projeto ou estudo fora do âmbito dá `404` indistinguível.
Suporte de Operações é leitura delegada; Comercial, Financeiro e colaborador de
instalador não recebem acesso. `lifecycle_status = NULL` não exclui um projeto.

A migração `a1c3e5f7b9d0` sucede `f3b5d7e9a1c2` e usa uma tabela de tracking para
provisionar apenas permissões/grants criados por si. JSON de input/resultado é
canónico, limitado a 2 MiB por objeto, validado sem coerções silenciosas, e o
hash cobre os dois textos canónicos. Preços, catálogos comerciais, frontend e
integrações de cálculo ficam fora deste PR.

Verificado no snapshot local não publicado:
- testes focados de API e migração SQLite: 7 aprovados;
- migração SQLite `upgrade head → downgrade f3b5d7e9a1c2 → upgrade head`: exits 0;
- não houve commit, push, deploy, restart ou alteração da produção.

## D-101 — Pedidos à equipa (chat) e jornada própria no Banco de Horas

**Pedidos.** Qualquer utilizador autenticado (`requests.create`) abre pedidos a
partir de um botão flutuante; cada pedido é um fio (`user_requests` +
`user_request_messages`, append-only) com estado `open|resolved`. Quem tem
`requests.manage` (Administrador e Chefe de Operações — por permissão, nunca por
nome) vê todos, responde, resolve e reabre numa caixa `/requests` com contagem
de abertos. O autor só vê os seus pedidos (404 nos alheios) e uma resposta
sua num pedido resolvido reabre-o. Limite de 20 pedidos abertos por autor;
respostas sem emails.

**Banco de Horas self-service.** Permissão `time_bank.log_own` (todos os papéis
com `time_bank.view_own`). `POST /api/time-bank/my-entries` (+ `/preview` e
`/{id}/reverse`) deriva a pessoa do contexto e o modo de cálculo da data
(seg–sex `standard`, sábado `saturday` ×1,5); domingo recusado (só Chefe/Admin,
modo manual); data futura recusada; um lançamento ativo por pessoa/dia (409).
Entra logo no saldo, avisos de limites mantêm-se (não bloqueiam); correção só
por anulação compensatória, e o utilizador só anula os seus lançamentos
`provenance.source = self_service`. Serviço único de cálculo
(`calculate_work_seconds`) — a pré-visualização é feita pelo servidor.

Migrações `b5e7a9c1d3f4` (permissões/grants rastreados, no-op em base vazia,
downgrade só remove o que criou) e `c6f8b0d2e4a5` (tabelas dos pedidos), sobre
`a1c3e5f7b9d0`.

Verificado no snapshot local: pytest SQLite 1131 passed / 11 skipped; focados
(self-service, pedidos, API do Banco de Horas) em PostgreSQL 16: 38 passed;
migração `upgrade → downgrade -1 → upgrade` em SQLite e PostgreSQL com exit 0;
Vitest 453 passed; lint, `tsc` e build verdes.

## D-102 — Frontend do dimensionamento de cabos: ferramenta embebida e alocada ao projeto

A ferramenta de dimensionamento (página única com motor JS validado) é
**embebida num iframe `sandbox="allow-scripts allow-downloads"` sem
`allow-same-origin`** e fala com o shell React por `postMessage` (protocolo
versão 1: `cable:ready/init/dirty/snapshot-request/snapshot/snapshot-saved/error`).
A ferramenta nunca grava: o shell pede um snapshot e grava por
`/api/cable-designs` (D-100) com `expected_version`; aprovar = guardar +
`approve` (409 se houver circuitos a rever); revisão aprovada abre só em
leitura. Um estudo pertence sempre a um projeto: separador «Cabos» no detalhe
do projeto e editor em `/projects/:projectId/cables/:designId`, pré-preenchido
com nome, cliente e morada.

O motor, os preços e os catálogos comerciais **não estão no Git**: a ferramenta
compilada (sem CDN, bibliotecas inline) vive num ficheiro privado
(`CABLE_TOOL_FILE`) montado só em leitura no backend e é servida por
`GET /api/cable-tool` (`{engine_version, sha256, html}`, `no-store`) apenas a
quem tem a nova capability `cable_design.view_costs` (administrador, chefe de
operações, PM; migração `d7a9c1e3f5b6`). `suporte_operacoes` mantém só
`cable_design.view`: vê lista, revisões e histórico, não abre a ferramenta.
Risco aceite: os preços chegam ao browser de quem tem `view_costs`. O `result`
guardado em BD não contém custos. Sem importação de `.json` da ferramenta antiga
nem equipamentos editáveis pela equipa; estados/«em obra»/partilha da ferramenta
original ficam fora (o Op_PM já tem projeto, ciclo de vida, versões e histórico).

Verificado: ver validação do snapshot; browser real (iframe + bridge) com criação
pré-preenchida, gravação (versão e hash novos), recarregamento, aprovação, leitura
apenas e nova revisão B; testes do motor 28/28 e do modo embed (inclui download
de PDF/DXF dentro do sandbox).

## D-103 — Ações rápidas em projetos, processo e fornecedores

A lista de Projetos reutiliza o controlo de ciclo de vida do detalhe, mostrando a
edição apenas quando a API fornece a autorização correspondente e mantendo a
confirmação, o PATCH e a mensagem de erro do detalhe. O Processo acrescenta uma
operação transacional para marcar ou desmarcar todas as subtarefas de uma etapa:
a permissão é verificada antes das escritas e cada alteração gera o mesmo registo
de histórico da operação individual. A lista de Fornecedores abre o detalhe
completo já devolvido pela API num modal acessível, com dados gerais, tipos,
materiais, contactos e notas, fechável por Escape ou clique fora.

Estas alterações não exigem migração nem alteram regras de visibilidade. A UI usa exclusivamente
flags e dados devolvidos pela API para decidir a disponibilidade dos controlos.

Os indicadores de chefia de tarefas concluídas usam `Task.completed_at` como
única data factual, convertem o instante para `Europe/Lisbon` antes de obter a
semana ISO e agrupam pelo PM responsável do projeto. A vista chama a capacidade
já usada por Performance/metas e intersecta `visible_tasks_query` com
`visible_projects_query`; projetos inativos/removidos logicamente ficam fora.
Tarefas sem `completed_at` nunca são inferidas a partir de `updated_at`. A
resposta inclui o detalhe de cada tarefa (ID, título, projeto e timestamp) e
conta separadamente as `ProjectSubtaskProgress` fechadas com `done_at` fiável;
registos sem essa data não entram no histórico semanal.

Cada etapa concluída do Processo expõe `completed_at` apenas quando todas as
suas subtarefas estão feitas e têm `done_at`; o valor é a data da última
subtarefa que a completou. A interface mostra essa data e oferece o filtro
«Etapas fechadas», sem criar tabela ou decidir permissões no cliente.

## D-104 — Alertas de etapas do processo (subscrição e notificações in-app)

Cada utilizador com `process_alert.use` (admin, chefe, PM, comercial, financeiro, suporte; não instalador) subscreve etapas do catálogo. O PUT `/api/me/process-alerts/subscriptions` substitui o conjunto completo do próprio utilizador (idempotente). Quando uma etapa transita de incompleta para completa (flush + verificação antes do commit em `set_subtask_done` / `set_stage_subtasks_done`), é criada uma notificação para cada subscritor ativo que: não é o ator, tem a permissão, não é instalador externo e pode ver o projeto. Listagem, contagem, marcar lida e marcar todas são sempre re-filtradas pela visibilidade atual do projeto; id alheio devolve 404; instalador externo recebe 403.

UI: o sino do cabeçalho (`ProcessAlertBell`) mostra a contagem de não lidas, faz polling de 60 s apenas com a aba visível, lista as últimas notificações, liga a `/projects/{project_id}` e permite marcar uma ou todas como lidas. Se a API responder 403, o sino não é renderizado. A página «Alertas» (`/alerts`) grava subscrições por fase com checkbox (PUT) e mostra o histórico com filtro «só não lidas». Nenhuma decisão de permissão é tomada no cliente.

## D-105 — Licenciamento e comunicações: SIM, UPAC, credenciais cifradas e contratos de excedente

O separador de licenciamento e comunicações do projeto ganha quatro blocos no
backend. Contrato da API para o frontend em `docs/PLANO_LICENCIAMENTO_SIM.md`.

**Comunicações (SIM).** `project_communication_data` acrescenta `whereversim_login`
(identificador de utilizador, texto — não é segredo), `operator_verified` e
`operator_verified_date`. Continua sem PIN, PUK, password ou token nesta tabela.

**Licenciamento.** `project_licensing_data` acrescenta `provisional_certificate_date`.
O estado (`licensing_state`) é **derivado na leitura**, não guardado: a etapa mais
avançada com data preenchida, por ordem `cadastrado` → `certificacao_pedida` →
`inspecionado` → `certificado_provisorio` → `certificado_definitivo`, ou
`sem_registo`. Não há dois sítios a divergir.

**Credenciais de portais (0..n por projeto).** Tabela `project_portal_credentials`.
A password é cifrada com Fernet (`app/security/secret_box.py`); a chave vem do
ficheiro indicado por `OPPM_SECRETS_KEY_FILE` (nunca um valor inline, nunca no repo).
Decisões:
- Falha fechada: sem chave, ficheiro ilegível ou chave inválida, gravar ou revelar
  uma password responde 503 e não grava nada em claro.
- Nenhuma leitura de lista/detalhe/edição devolve a password: só `has_password`.
- Só `POST .../credentials/{id}/reveal` devolve a password, com permissão própria
  (`project.credentials.reveal`). Antes de devolver, regista no histórico
  `field_name=password_revealed` com `changed_by_person_id` e `changed_at`, **sem valor**.
  Se o registo falhar, a password não sai.
- O histórico de alteração de password regista só `password` com o marcador
  `[definida]` e a nota «password alterada» / «password removida».
- Remoção lógica: `deleted_at` preenchido e `password_encrypted` posto a NULL no mesmo passo.
- Permissões `project.credentials.edit` e `project.credentials.reveal`, concedidas a
  `administrador`, `chefe_operacoes` e `project_manager`. Visibilidade da lista:
  `project.view_communication_data` (mesmo âmbito do M2M).
- Erros de validação destas rotas respondem 422 `{"detail": "Corpo inválido."}` sem
  eco do corpo, via `app/api/no_echo_route.py` (`NoEchoRoute`). Aplicado também aos
  contratos de excedente, porque também podem transportar texto sensível.

**Contratos de venda de excedente (0..n por projeto).** Tabela
`project_surplus_contracts`, com remoção lógica e histórico por registo
(`record_id`). Leitura: `project.view_licensing_data`; escrita:
`project.edit_licensing_data` com o âmbito de edição do projeto (ou delegação).

**Histórico.** `project_data_history` ganha `record_id` (nulo nas entidades 1:1).
`entity_type` aceita `credential` e `surplus`; cada um exige a permissão de leitura
da sua entidade.

**Migração.** `b2d4f6a8c0e1` (revises `e9b1d3f5a7c8`). Upgrade/downgrade/upgrade
provados em SQLite (`tests/test_licensing_state.py`). Quem não tem papéis ainda
(BD antes do seed) não recebe concessões: o seed concede. O downgrade remove só o
que a migração criou, via `project_credentials_permission_provisioning`.

**Ajuste em testes existentes.** Em `test_client_report_permissions_migration.py`, os
dois `upgrade("head")` que afirmavam a versão passaram a `upgrade(THIS_REVISION)`
(`e9b1d3f5a7c8`), porque a head passou a ser `b2d4f6a8c0e1`. Nenhuma asserção de
permissões mudou.

**Fora de âmbito.** Frontend; UPAC como campo de licenciamento existente, sem alteração
de modelo; rotação de chave Fernet (um re-cifrar futuro, sem migração agora).

**Resolução de projeto no importador SIM.** No layout `sim_v1`, o nº do Excel é
ligado pelo prefixo numérico `^\s*(\d+)_` do `ProjectExternalId.external_id`
com origem `solcor_nomenclatura_xlsx`; a correspondência do número é exata e não
confunde prefixos como `12` e `123`. Só projetos ativos contam, e várias
nomenclaturas do mesmo `project_id` contam como um projeto. Um projeto liga, zero
são reportados como não encontrados e mais de um como ambíguo (apenas número e
quantidade), sem aplicar essa linha. A presença de uma nomenclatura correspondente
bloqueia o fallback, mesmo quando só existem projetos inativos ou quando os ativos
são ambíguos. `legacy_excel_licensing` é fallback exato apenas na ausência de
qualquer correspondência de nomenclatura. O layout legado mantém a resolução
inalterada. Os mapas são carregados uma vez por execução; ver também
`docs/DATA_IMPORTS.md`, secção 2b.

## D-107 — Painel principal: mapa e obras a decorrer/próximas

O topo de `/` apresenta as obras em construção e em preparação, antes dos
indicadores e blocos existentes do painel. `GET /api/dashboard/works` devolve
duas listas agregadas, sempre derivadas de `visible_projects_query`, apenas
para projetos ativos e para os códigos de ciclo de vida `construcao` e
`preparacao`. A lista em preparação ordena por início previsto (data da janela
da obra; na ausência, data de início do projeto; sem data no fim). Cada linha
inclui PM, equipa/instalador e a tarefa aberta com prazo mais próximo (sem
prazo no fim; estados concluído/cancelado não contam). Não há migração.

O mapa compacto só é pedido/renderizado com `map.view`; reutiliza `/api/map/data`
e o componente Leaflet partilhado com a página Mapa. Mostra projetos visíveis
ativos com coordenadas em construção/preparação, com cores de ciclo de vida
distintas e clique para abrir o projeto. Sem provider de tiles mantém o aviso
de fallback existente; a falta de `map.view` não oculta as duas listas. Em
ecrãs estreitos, mapa e listas empilham-se. Os restantes blocos do painel
mantêm-se abaixo, sem alteração ao seu cálculo de tarefas.

## D-106 — Inventários separados por proprietário (Solcor e Verde Milenar)

O stock é separado por proprietário; os artigos do catálogo continuam partilhados.
Cada localização tem um `owner` (`solcor` ou `verde_milenar`). A migração
`d4f6b8c0e2a3` preenche localizações existentes com `solcor` e cria a central
por proprietário. Cada inventário mantém a sua própria localização central e os
totais nunca são somados entre proprietários. Transferências entre proprietários
são recusadas com HTTP 400. O downgrade falha fechado, sem alterar o schema,
quando existem duas centrais ativas, pois a regra anterior só admite uma central.

## D-108 — Ficha de segurança por projeto

Cada projeto tem uma ficha de segurança 1:1 (`project_safety_sheets`) com
versão otimista, trabalhadores em registos ligados a `Person` quando existe
referência (mais nome snapshot), e histórico append-only por versão. A edição
usa `expected_version`; versão desatualizada devolve 409. O preenchimento
inicial dos trabalhadores combina chefes das equipas atribuídas e pessoas com
associação ativa aos instaladores atribuídos; a lista continua editável.

Leitura e impressão seguem a visibilidade do projeto. A escrita exige
`can_edit_project` ou `project.safety_sheet.edit` e mantém o âmbito de leitura;
a capacidade é provisionada para administrador, chefe, PM e suporte de
operações. A impressão é HTML A4 escapado, sem geração PDF no servidor — o
browser faz «Imprimir / Guardar como PDF». Contrato em
`docs/PLANO_FICHA_SEGURANCA.md`; migração `e5a7c9d1f3b4` após
`d4f6b8c0e2a3`.

## D-109 — Apagar projetos (remoção lógica e restauro)

- Apagar é sempre lógico: `projects.deleted_at` / `deleted_by_person_id`; nunca se apaga fisicamente. Motivo obrigatório, registado em `project_history`.
- `project.delete` (administrador, chefe_operacoes) e `project.restore` (administrador), provisionadas pela migração `f6b8d0e2a4c5`. Flags `can_delete` / `can_restore` calculadas no servidor.
- Projeto apagado sai de listas, detalhe (404), mapa, calendário, painel, tarefas, inventário, pedidos de material, metas/indicadores, relatórios de cliente, alertas, ocupação de equipas e avisos de ausências.
- Importações (notas, SIM/credenciais, licenciamento) nunca escrevem num projeto apagado nem criam um duplicado dele: a linha fica indisponível e exige novo preview. A criação na importação de notas é serializada entre lotes (lock transacional em PostgreSQL).
- Histórico de um projeto apagado é consultável só com `project.restore`. Restaurar devolve o projeto a todos os caminhos.

## D-110 — Feriados no calendário de férias

A tabela `holidays` guarda data, nome, âmbito (`nacional`, `municipal` ou
`empresa`) e estado ativo. A migração `a7c9e1f3b5d6` (sobre
`e5a7c9d1f3b4`) cria os feriados nacionais fixos e móveis de Portugal para
2025–2030, calculando a Páscoa pelo computus gregoriano; o downgrade remove a
semente e apenas as permissões/grants que a migração provisionou. Todos os
utilizadores internos autenticados podem consultar feriados; `holiday.manage`
é concedida a administrador e chefe de operações para gerir registos.

O calendário de férias mostra feriados ativos com cor própria, nome acessível
e tooltip. Os aniversários já fornecidos pelo dashboard continuam visíveis na
grelha com apresentação distinta e legenda. A gestão permite acrescentar
feriados municipais/da empresa, desativar e reativar registos. Esta alteração
não muda cálculos de dias úteis: se essa regra for aprovada numa fase futura,
os pontos a rever são `services/installers.py:business_day` (usado também por
`services/process.py`, `services/planning.py` e `services/my_process.py`) e as
regras de dias da semana do Banco de Horas em `services/time_bank.py` e
`services/time_bank_ledger.py`.

**Verificado:** computus, seed nacional, listagem por intervalo, permissões,
remoção lógica e migração up/down/up. Backend completo: 1355 passed, 13
skipped; Vitest: 594 passed; `tsc` e build terminam com exit 0.

## D-111 — Trabalho concluído por semana no relatório de cliente

O relatório automático do projeto e a pré-visualização mostram «Trabalho
concluído», agrupado por semana ISO em Europe/Lisbon, com datas locais. A
agregação reutiliza `services/performance.py:completed_tasks_by_week`: inclui
apenas tarefas `done` com `completed_at`, pontos de contacto de etapas com
`contact_done_at` e subtarefas `done` com `done_at`; `updated_at` nunca prova
uma conclusão. O âmbito é só o projeto do relatório.

O período começa no último envio bem-sucedido (`sent_at`); antes do primeiro
envio usa-se a janela existente de sete dias. Sem registos, a secção indica
«Sem trabalho concluído neste período». O modelo `Task` não tem flag de
visibilidade/interno; por isso, as tarefas expõem exclusivamente título e data,
sem notas, responsáveis ou custos. Títulos são escapados como HTML. Não é
necessária migração.

## D-112 — Fotografia principal por instalação

Cada projeto pode ter uma única fotografia principal, substituível e removível.
Os bytes ficam em `PROJECT_PHOTO_DIR`, por omissão `/app/data/project_photos`
(no volume de dados já montado), com override por ambiente para testes. A BD
armazena apenas nome UUID e tipo detetado; nomes enviados pelo cliente nunca
entram no caminho. Aceitam-se JPEG/PNG/WebP por assinatura binária, até 10 MB.
A leitura e escrita usam endpoint autenticado: ver exige âmbito de projeto;
carregar/remover exige `can_edit_project` (PM atribuído, chefe ou administrador).
Uploads/substituições/remoções acrescentam uma entrada `photo_primary` a
`project_history`; o ficheiro anterior só é removido depois do commit.

Pillow não está no `backend/.venv` nem em `requirements.txt`, pelo que não se
adiciona dependência: EXIF/GPS permanece no ficheiro original. Não se gera
miniatura nem se pede uma imagem por projeto na listagem; a foto aparece apenas
no detalhe para evitar N pedidos adicionais. O endpoint de leitura envia
`nosniff` e `Cache-Control: private`.

## D-113 — Categorias e pesquisa no inventário

O catálogo apresenta artigos agrupados pela lista canónica devolvida por
`GET /api/inventory/categories` (requer `inventory.view`): Painéis,
Inversores, Baterias, Estruturas, Cabos DC, Cabos AC, Proteções/Quadros,
Conectores, Monitorização/Comunicação, Consumíveis e Outros. O campo
`InventoryItem.category` permanece texto nullable, não enum na base de dados;
`null` é apresentado como «Sem categoria» e agrupado em «Outros/Sem
categoria». Categorias antigas não incluídas na lista também ficam nesse grupo,
mas o valor original continua visível e não é reescrito por migração nem por
leitura. A validação de novas categorias normaliza acentos e maiúsculas, sem
alterar valores já guardados.
Aliases legados explícitos (ex. «Cabo DC» → «Cabos DC») normalizam novas entradas e agrupam no frontend; um PATCH aceita uma categoria histórica desconhecida apenas quando mantém o valor guardado.

A pesquisa no cliente aplica-se a nome, SKU, categoria, fabricante/modelo se
algum dia forem fornecidos, ignora diferenças de acentuação e abre as secções
com resultados. O estado recolhido/expandido persiste em `localStorage`; a opção
para esconder categorias vazias só remove grupos sem artigos, sem alterar o
catálogo. Os artigos e movimentos continuam filtrados pelo proprietário
selecionado; saldos por localização são calculados no servidor a partir dos
movimentos e devolvidos por artigo (`location_stocks`), sem misturar
proprietários. Movimentos antigos sem localização são preservados como
«Sem localização (legado)» nos cálculos aplicáveis.

A secção de Painéis mostra stock físico por localização, mas o modelo atual de
`InventoryItem`/`InventoryItemRead` não tem potência nominal (Wp), fabricante
nem modelo. A interface assinala estas ausências em vez de inventar valores;
a tabela poderá apresentar esses dados quando forem adicionados ao modelo/API.

## D-114 — Marcos de pagamento por projeto

Cada projeto pode ter quatro marcos de pagamento: `adjudicacao`,
`entrada_obra`, `fim_obra` e `certificado_final`, nesta ordem. Os códigos são
estáveis; uma linha em `project_payment_milestones` representa um marco, com
unicidade por projeto e código. Sem linha significa não recebido. Não há
backfill a partir do ClickUp e não se inferem datas ou autores históricos.

`payment.view` é concedida por omissão a administrador, chefe de operações,
financeiro e project manager. `payment.edit` é concedida a administrador e
financeiro. Ambas respeitam o âmbito normal de projeto (`can_view_project`);
estas permissões não alteram `project.view_all` nem o âmbito dos restantes
papéis. A migração `a6c8e0f2d4b1` sucede `f9c2a4e6b8d0` e acompanha as linhas
de permissões e concessões que cria, para o downgrade preservar dados
preexistentes.

Uma alteração real atualiza o marco e acrescenta um evento a
`project_history` na mesma transação. Repetir o estado atual não escreve na
tabela nem no histórico. A lista devolve os quatro indicadores numa consulta
agregada por página e só inclui os valores quando o utilizador tem
`payment.view`; o detalhe usa `can_edit_payments` calculado no servidor.

**Verificado:**

- `alembic heads` devolveu um único head (`a6c8e0f2d4b1`).
- `pytest -q tests/test_project_payment_migration.py` passou (4 testes), cobrindo upgrade/downgrade/upgrade em base vazia e com dados, preservação de concessões preexistentes e paridade catálogo/BD.
- `python -m compileall -q app tests` passou.
- No frontend, Vitest passou com 93 ficheiros e 804 testes, `npm run lint` passou e `npm run build -- --configLoader runner` terminou com sucesso (com aviso de bundle grande).
- Os testes HTTP desta feature foram tentados com TestClient, mas a primeira chamada GET ficou bloqueada no sandbox; não estão contados como verificados e devem ser executados pelo coordenador.

## D-115 — Preferência pessoal para a apresentação da lista de projetos

Cada utilizador pode guardar a sua própria ordem e seleção de colunas, além de
três opções de linha: ações, etiquetas de aviso e controlos inline. O projeto
continua a usar a API de preferências e vistas pessoais existente, cujo JSON
fica associado à conta; não há predefinição por papel nem migração. Configs
anteriores sem `row_options` recebem `true` nas três opções, preservando o
comportamento atual.

As novas colunas Cliente, Morada, Contacto e email e Notas ficam desligadas por
omissão. A lista usa apenas os campos já presentes no read model do projeto;
campos anulados por esse read model continuam a aparecer vazios. As opções de
linha controlam apenas o que o cliente mostra: apagar, editar o PM e alterar o
estado continuam sujeitos às capacidades calculadas pelo servidor para cada
projeto.

**Verificado:**

- `npm run lint` passou (`tsc --noEmit`).
- `npx vitest run --configLoader runner` passou com 93 ficheiros e 808 testes.
- `npm run build -- --configLoader runner` terminou com sucesso; o Vite assinalou o bundle principal acima de 500 kB.
- `python -m compileall -q app tests` passou.
- Validação final pelo coordenador: backend completo **1468 passed, 12 skipped**; frontend **93 ficheiros, 809 testes**; lint e build aprovados.
- Revisão independente aprovada após corrigir o fallback para Projeto quando a filtragem de permissões remove todas as colunas.
- Browser em staging sintético: reordenação por teclado, ocultação de ações/controlos, coluna Cliente, persistência após reload, mobile 390 px sem overflow horizontal e sem erros JavaScript.

## D-116 — Criação manual de projetos

`POST /api/projects` cria projetos pela UI com `project.edit_all`, incluindo
um evento de criação e uma entrada de histórico por campo preenchido na mesma
transação. Partilha com a promoção de staging a inicialização operacional:
ativo, datas estimadas da obra, fase atual nula e
processo sem progresso marcado, como na promoção. Sem estado indicado, usa
`on_hold_cliente`, como a promoção sem estado de origem. `ProjectExternalId`
não é criado: um UUID interno não identifica um sistema externo. Nomes
normalizados pela função partilhada `normalize_key` são recusados; prefixos
numéricos iguais nos nomes guardados usam `^\s*(\d+)_`, e a consulta aceita
espaço ou `_` após os dígitos. Prefixos iguais só são aviso quando o nome da
fase difere. `entered_at` é o momento da criação manual; a promoção de staging
continua a usar `start_date` para conservar a semântica do ClickUp legado. Um
PM atribuído tem de ser uma pessoa ativa cujo utilizador tenha o papel
`project_manager`.

## D-117 — Viaturas: o Op_PM não guarda reservas

A página Viaturas é outra forma de usar as reservas que já existem no bot de
Telegram, que continua a funcionar. O Op_PM não cria tabelas de reservas:
manter duas listas obrigaria a sincronizá-las e, mais cedo ou mais tarde, a
mesma viatura ficava reservada duas vezes. As rotas falam com uma
`VehicleSource`; os conflitos são decididos pela fonte, que é a única a ver as
duas entradas. Enquanto a ligação ao bot não existir, só há a fonte `beta`
(memória, dados de exemplo), que pode correr em produção porque o menu, a
página e o formulário dizem que é um teste e que as reservas não contam.
`VEHICLES_SOURCE=off` esconde a página. Custos, prazos e ligação a projetos
ficam de fora de propósito. Contrato em `docs/API_VEHICLES.md`.

## D-118 — Personalização visual: cores por elemento e cores de PMs e instaladores

São duas coisas separadas. A **aparência** é de cada conta
(`/api/me/appearance`) e não muda nada para os outros. As **cores de PMs e
instaladores** são globais (tabela `entity_colors`, `/api/entity-colors`): toda
a gente as vê, só as muda quem tem `entity_color.manage` (administrador e chefe
de operações; pode ser dada a outros papéis). Sem linha na tabela, vale a cor
original.

Os componentes não usam cores fixas nem os tons da paleta para menu, barra de
topo, tabelas, botões, elementos ativos e hover: usam os tokens de
`frontend/src/styles/elements.css`, que por omissão apontam para a paleta. As
escolhas da pessoa são variáveis no `<html>`, calculadas em
`src/theme/elements.ts`, à parte para claro e escuro. O texto cumpre sempre
WCAG AA: fundos com texto normal (página, cartões, linhas, hover) são levados
para tons claros no modo claro e escuros no escuro, e a janela avisa quando
ajustou uma cor. `src/theme/paletteBase.ts` é cópia das cores das paletas; um
teste falha se deixar de coincidir com o CSS.

Para mostrar um PM ou instalador numa vista nova: `<EntityTag>`, `<Avatar
personId>` ou, em barras cuja cor já diz o estado, a classe `entity-stripe`.
Passar o id sempre que existir: pelo nome a cor só aparece se não houver duas
pessoas com esse nome e cor definida.
