# Assistente Claude

Botão **Assistente** na barra de topo (quem tem `ai.use_tools`: Administrador,
Chefe de Operações e PMs). Abre um painel lateral para perguntar sobre obras,
tarefas, planeamento e pedidos de material, e para pedir rascunhos (emails a
clientes, pedidos a fornecedores, resumos).

## O que faz e o que não faz

- **Consulta** através das mesmas regras de âmbito da aplicação: vê exatamente o
  que a pessoa vê (um PM só as suas obras; o Chefe todas).
- **Não altera nada nem envia nada.** Rascunhos são texto com botão "Copiar".
- Se a pessoa estiver numa obra, o assistente sabe qual é ("desta obra").
- A conversa fica só no browser (sessionStorage) e apaga-se ao sair da conta.
- Cada pergunta e cada consulta ficam no `ai_audit_log` (quem, o quê, quando).
- Limite por pessoa: `CLAUDE_REQUESTS_PER_HOUR` (40 por omissão).

## Ferramentas (só leitura)

| Ferramenta | Usa |
|---|---|
| `procurar_obras` | `list_projects` (âmbito `visible_projects_query`) |
| `ver_obra` | `get_visible_project`, `list_tasks`, `list_calendar_events`, `list_requests` (pedidos só com acesso ao inventário) |
| `listar_tarefas` | `list_tasks` (`visible_tasks_query`) |
| `ver_planeamento` | `list_calendar_events` (máx. 62 dias) |
| `listar_pedidos_material` | `list_requests` (só com `inventory.view` ou `material_request.create`) |

## Como está montado

- `backend/app/services/assistant.py`: Messages API com tool use, SDK oficial
  `anthropic` (2.x), modelo `CLAUDE_MODEL` (por omissão `claude-opus-5-5`),
  até 8 rondas de ferramentas por pergunta, cache do prompt de sistema e das
  ferramentas. Os dados da obra vão para a API da Anthropic (decisão de
  29/11/2026); a Anthropic não treina modelos com dados da API por omissão.
- `backend/app/api/routes_assistant.py`: `GET /api/assistant/status`,
  `POST /api/assistant/chat`.
- `frontend/src/features/assistant/`: painel, histórico e markdown simples
  (convertido em elementos React, nunca HTML cru).

## Ligar no servidor

1. Criar uma chave em console.anthropic.com (conta da empresa, com limite de gastos).
2. Guardá-la num ficheiro privado, uma linha, fora do Git (ex.: junto das outras chaves),
   montado só de leitura no contentor do backend.
3. No `.env`:

```
CLAUDE_ENABLED=true
CLAUDE_API_KEY_FILE=/caminho/no/contentor/claude-api-key
CLAUDE_MODEL=claude-opus-5-5
CLAUDE_REQUESTS_PER_HOUR=40
```

A chave é lida a cada pedido: trocá-la não exige reiniciar. Sem chave, o painel
diz que o assistente não está ligado e o resto da aplicação funciona igual.
Nunca colar a chave em chats ou emails.
