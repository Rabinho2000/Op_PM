# Metas e indicadores

> Ver `docs/PLAN_OPERATIONS_MVP.md` secção 8 para o desenho completo.

## Uma única página

O menu tem só **"Metas e indicadores"** (`/performance`) — nunca "Metas" e
"Dashboards" separados, por pedido explícito. A homepage (`/`) continua a
ser o painel operacional do dia a dia (Fase 1.5); esta página é sobre
objetivos e progresso ao longo do tempo.

## Regras de conclusão: métricas históricas e estado derivado

Há duas regras complementares, consoante o indicador:

- **Metas históricas dependentes de datas e indicadores anuais (`yearly`) de
  instalações e kWp:** a data de ligação UPAC (`Project.upac_connection_date_raw`)
  é a data de construção quando está em ISO e o projeto está em `construido`,
  `entregue_cliente` ou `certificado_final`. Sem data de ligação válida, usa-se
  a primeira `Task` de comissionamento com `status == "done"` e
  `completed_at`. A conclusão da etapa Comissionamento do Processo, datas de
  certificado e o estado atual, por si só, não criam uma data histórica.
- **Estado derivado do portefólio:** `compute_project_task_summary` também
  classifica como `concluido` um projeto cujo `lifecycle_status` seja
  `entregue_cliente` ou `certificado_final`, mesmo que a checklist de tarefas
  esteja incompleta, conforme D-085. Esta regra altera a classificação
  derivada usada no portefólio, não as métricas históricas baseadas em datas.

Metas, indicadores anuais, acumulado diário e projetos concluídos sem data
reutilizam a mesma regra em `app/services/performance.py`. Um projeto
concluído sem data de ligação ou tarefa concluída aparece em
`completed_without_date` e não é atribuído a um ano.

## Métricas suportadas (`GoalPeriod.metric`)

| Código | Cálculo |
|---|---|
| `installations` / `projects_completed` | Contagem de projetos com comissionamento concluído no período (mesmo cálculo para as duas — ver nota abaixo) |
| `kwp` / `power_installed` / `power_delivered` | Soma de `Project.power_kwp` desses mesmos projetos (as três métricas produzem hoje o mesmo valor — ver nota) |
| `projects_certified` | Contagem de `ProjectLicensingData.certificate_date` dentro do período |

**Nota sobre métricas equivalentes:** o pedido original lista
`installations`, `projects_completed`, `kwp`, `power_installed` e
`power_delivered` como conceitos distintos, mas o modelo de dados atual
não distingue "potência instalada" de "potência entregue" (produção
real), nem "instalação concluída" de "obra concluída". Em vez de inventar
uma distinção sem dados para a sustentar, todas usam a mesma fonte de
verdade — documentado aqui explicitamente e em
`docs/OPEN_QUESTIONS.md`, revisível quando o negócio confirmar a
distinção real (ex. produção via `ProjectLicensingData.annual_production_kwh`).

## Progresso de uma meta (`GET /api/performance/goals`, `/summary`)

Tudo calculado no servidor (nunca no frontend a partir de listas
completas — D-041):

```
percent        = realizado / objetivo × 100
falta          = max(0, objetivo − realizado)
ritmo_esperado = objetivo × (dias_decorridos / dias_totais_do_periodo)
projeção       = realizado / dias_decorridos × dias_totais_do_periodo
```

`pace_status`: `ahead` (acima do ritmo esperado), `on_track` (exatamente
no ritmo), `behind` (abaixo), `no_target` (objetivo ≤ 0). Ritmo/projeção
são quantizados a 3 casas decimais — divisão de `Decimal` sem isto produz
dízimas com dezenas de casas, inúteis para apresentação.

## Indicadores históricos (`GET /api/performance/summary`)

- `portfolio` — projetos por estado (`nao_iniciado`/`em_curso`/`concluido`,
  reaproveitando `compute_project_task_summary` — nunca uma segunda
  definição de estado), mais kWp por estado, certificadas, e "entregues
  pendentes de certificação" (concluído mas sem `certificate_date`).
- `yearly` — instalações e kWp desde o primeiro ano com data de construção
  válida até ao ano atual, com anos intermédios a zero e limite inferior em
  2000. Sem nenhuma data válida, apresenta os últimos 5 anos.

## UI (`frontend/src/pages/Performance.tsx`)

- Filtros: ano, tipo de período (ano inteiro/semestre/trimestre/mês) com o
  seletor de semestre/trimestre/mês correspondente a aparecer só quando
  relevante, e PM (ou "todos os PM e empresa") — todos enviados ao
  servidor (`GET /api/performance/summary`), nunca filtrados no cliente a
  partir de uma lista completa.
- "Nova meta" e "Editar" (por meta) atrás de `performance.manage_goals` —
  editar altera `target_value`/`notes`; o progresso nunca é editável
  diretamente, é sempre recalculado a partir dos dados reais.

## Permissões

`performance.view_all` (Chefe/Admin/Comercial/Financeiro — leitura
apenas para os dois últimos), `performance.view_own` (PM — só as suas
metas + as da empresa), `performance.manage_goals` (Chefe/Admin, CRUD de
`GoalPeriod`).
