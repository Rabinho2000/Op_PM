# Planeamento → calendário Outlook dos responsáveis

Cada marcação manual do Planeamento é criada no Outlook a partir de uma caixa
de correio do planeamento, com os responsáveis da marcação como **convidados**.
Assim aparece no calendário Outlook de cada responsável (computador e
telemóvel). Editar, arrastar para outro dia, mudar responsáveis ou cancelar na
app atualiza ou cancela o evento no Outlook de todos.

- Eventos do Processo (gerados) **não** são enviados.
- Uma série semanal dá um evento no Outlook por ocorrência.
- O envio corre depois de a marcação estar gravada; se o Outlook falhar, a
  marcação fica na app com o estado «Não foi possível enviar» e pode ser
  reenviada (botão «Tentar novamente» no detalhe do evento, ou
  `python -m app.cli.calendar_sync` para todas as pendentes).
- Desligado por omissão. Código: `backend/app/services/calendar_sync.py`,
  `backend/app/adapters/graph_calendar.py`.

## O que a TI precisa de configurar (Microsoft 365)

1. **Caixa de correio do planeamento**, por exemplo `planeamento@<domínio>`
   (caixa partilhada serve). É o organizador dos eventos.
2. **Registo de aplicação** no Microsoft Entra (pode ser o mesmo da API) com a
   permissão de **aplicação** do Microsoft Graph `Calendars.ReadWrite`, com
   **consentimento de administrador**.
3. **Restringir** essa permissão à caixa do planeamento (recomendado), com uma
   Application Access Policy no Exchange Online:

   ```powershell
   New-DistributionGroup -Name "OpPM Planeamento" -Type Security -Members planeamento@<domínio>
   New-ApplicationAccessPolicy -AppId <client-id> -PolicyScopeGroupId "OpPM Planeamento" -AccessRight RestrictAccess -Description "Op_PM: só a caixa do planeamento"
   ```

4. Um **segredo de cliente** (ou certificado), entregue por canal seguro —
   nunca por email ou chat.

## Configuração no servidor

```
GRAPH_ENABLED=true
GRAPH_TENANT_ID=<tenant-id>
GRAPH_CLIENT_ID=<client-id>
GRAPH_CLIENT_SECRET_FILE=/caminho/para/o/segredo   # ficheiro com uma linha
GRAPH_CALENDAR_SYNC_ENABLED=true
GRAPH_PLANNING_MAILBOX=planeamento@<domínio>
```

Os responsáveis têm de ter email na ficha de pessoa; quem não tiver não é
convidado. Depois de ligar, `python -m app.cli.calendar_sync` envia as
marcações que ficaram pendentes.
