# API — Viaturas partilhadas

Página **Viaturas** (`/vehicles`): quem tem cada carro, calendário semanal,
reservar, iniciar e terminar viagens. É outra forma de usar o sistema de
reservas que já existe no Telegram, não um substituto.

## Onde estão os dados

O Op_PM não guarda reservas nem viaturas (D-117). Tudo passa por uma
`VehicleSource` (`backend/app/services/vehicles.py`), escolhida por
`VEHICLES_SOURCE`:

| Valor | Comportamento |
| --- | --- |
| `off` (omissão) | Página escondida; a API responde 503. |
| `beta` | Dados de exemplo, em memória, refeitos todos os dias. `sample_data: true` faz a página avisar que as reservas não contam. |

A ligação ao bot ainda **não existe**: será mais um adaptador em
`backend/app/adapters/`, com o mesmo contrato.

## Acesso

Permissão `vehicle.use`, para todos os papéis internos. O colaborador externo
de instalador não a tem. Cada pessoa só altera, liberta, inicia e termina as
próprias reservas. As respostas trazem o nome do condutor e `is_mine`; o email
nunca é devolvido.

## Endpoints

| Método e caminho | Para quê |
| --- | --- |
| `GET /api/vehicles` | Viaturas, localização, autonomia, viagem em curso e reserva seguinte. |
| `GET /api/vehicles/bookings?from=&to=` | Reservas entre dois dias, incluídos, na hora de Lisboa (máx. 62 dias). |
| `POST /api/vehicles/bookings` | Reservar. `start_at: null` = levar a viatura já. |
| `PATCH /api/vehicles/bookings/{id}` | Alterar. Com a viagem em curso, só a entrega e o destino. |
| `DELETE /api/vehicles/bookings/{id}` | Libertar uma reserva que ainda não começou. |
| `POST /api/vehicles/bookings/{id}/start` | Iniciar viagem (também antes da hora, no próprio dia). |
| `POST /api/vehicles/bookings/{id}/finish` | Terminar: `location`, `range_km`, `note` opcional. Repetir nas 2 horas seguintes corrige. |

Datas sempre com fuso horário. Erros: 403 (reserva de outra pessoa), 404, 409
(conflito de horário ou estado que não permite a operação), 422 (dados
inválidos), 503 (fonte desligada ou sem resposta). O `detail` é texto para
mostrar à pessoa.

## O que a ligação ao bot tem de garantir

1. Listar viaturas (com localização e autonomia) e reservas por intervalo.
2. Criar, alterar, libertar, iniciar e terminar **em nome de uma pessoa**,
   identificada pelo email da empresa.
3. Aplicar no próprio bot as regras de conflito, para o Telegram e o Op_PM
   nunca aceitarem duas reservas para a mesma viatura e hora.
4. Continuar a enviar os avisos no grupo de Telegram, seja qual for a origem.
5. Aceitar terminar só com localização e autonomia; a observação é opcional.
