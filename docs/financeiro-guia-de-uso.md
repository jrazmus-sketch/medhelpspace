# Gestão financeira — orientações de utilização

Guia de uso do módulo Financeiro (Planejamento Financeiro — versão 3), no texto enviado à Karina em 17/12/2026 e
confirmado por ela em 19/12/2026. Manter este arquivo atualizado a cada mudança no módulo (Karina 19/12/2026); o
registro técnico está em `docs/project-record/commerce-and-fiscal.md`.

Acesso: Admin › Gestão financeira. O módulo abre só para administradores gerais e de faturamento. Nada é apagado:
cancelar, arquivar, substituir e reabrir deixam o registro anterior no histórico, com o motivo, a data e quem fez.

## 1. Configurações (comece por aqui)

- Data de abertura da empresa: já registrada (04/06/2025).
- Saldo inicial: informe a data e o saldo da conta. Sem ele, o "Saldo financeiro disponível" fica pendente.
- Percentual estimado para provisão dos tributos: usado só como estimativa no indicador "Impostos provisionados"; não
  substitui o valor da guia.

## 2. Despesas

- "Nova despesa": descrição, fornecedor, categoria, valor, origem dos recursos (empresa ou sócia), data, competência,
  vencimento, data do pagamento, forma de pagamento e produto / centro de custo. Se houver despesa parecida em data
  próxima, a tela avisa da possível duplicidade antes de salvar.
- Filtros por situação (A pagar, Previstas, Pagas, Canceladas), competência, categoria, origem, produto e documentos.
- "Marcar como pagas": selecione várias despesas e informe a data do pagamento. Ao pagar uma fatura de cartão, marque
  assim as compras dela; nenhuma despesa nova é criada.
- Menu de cada despesa: editar / confirmar com o valor real, anexar documento, marcar "documento não aplicável" (com
  motivo), confirmar despesa da sócia, cancelar (com motivo).
- Recorrências: em Despesas › Recorrências, cadastre assinaturas e serviços mensais ou anuais. A próxima ocorrência
  aparece como "Prevista"; quando a fatura chegar, use "Editar / confirmar com o valor real".
- Categorias: botão "Categorias", para criar novas.

## 3. Documentos

- "Enviar documentos": envie os arquivos e vincule cada um à despesa, venda, mês de tributo ou movimentação a que
  pertence.
- "Documentos pendentes" lista as despesas confirmadas que ainda não têm documento.
- "Substituir arquivo" cria uma nova versão (a anterior é mantida); "Arquivar" tira o documento da lista de ativos sem
  apagá-lo.
- Toda noite, às 03h00, os arquivos novos são copiados para um armazenamento privado separado. A situação aparece em
  Visão geral › Cópia de segurança.

## 4. Sócia

- Despesas pagas com o seu dinheiro aparecem aqui, agrupadas por situação (aguardando documentação, aguardando
  confirmação, reembolsável, reembolsada).
- "Nova movimentação": reembolso, aporte de capital, empréstimo da sócia, devolução de empréstimo, pró-labore, encargos
  do pró-labore, distribuição de lucros ou outra retirada.
- Num reembolso, use "Vincular despesas ao reembolso" para indicar quais despesas ele paga.
- "Saldos da sócia" mostra dois saldos separados, que nunca se somam: reembolso de despesas e empréstimos.

## 5. Receitas

- Vendas: todas as vendas do Revalida e do ClinAct, sem testes internos e sem matrículas de R$ 0.
- Competência fiscal: registre a regra de competência só depois que o contador confirmar ("Regra de competência"),
  depois aplique-a às vendas. Também é possível informar a competência de uma venda individualmente, com motivo.
- Estornos: cada estorno ou chargeback fica registrado à parte; a venda original nunca é alterada. "Novo estorno
  manual" serve para um estorno que a plataforma não trouxe. O efeito fiscal de um estorno é registrado só depois que o
  contador o definir.

## 6. Tributos

- "Gerar meses desde a abertura" cria os meses do Simples Nacional; "Adicionar mês" cobre um mês fora dessa contagem.
- Em cada mês, digite o que o PGDAS-D e o DAS informam: valor oficial, vencimento, data e valor pagos, e anexe a
  declaração, o recibo, o extrato da apuração, a guia e o comprovante. Valor oficial em branco significa apuração
  pendente. A plataforma não calcula tributo.
- Declaração anual (DEFIS): "Novo ano", depois anexe a DEFIS e o recibo.
- 2026 fica como histórico em regime de caixa; a partir de 2027 a base é por competência.

## 7. Notas fiscais

- A emissão e o cancelamento continuam na tela de Notas Fiscais, como antes.
- Aqui ficam a exportação da lista de NFS-e, o registro das substituições (nota cancelada ligada à que a substituiu,
  com motivo) e os arquivos PDF / XML de cada nota.

## 8. PagBank

- "Importar extrato": escolha o tipo (Transacional para vendas e eventos; Financeiro para liberações), selecione o
  arquivo (JSON ou CSV, até 20 MB) e confira a prévia antes de gravar.
- Informe todos os dias que o arquivo cobre, inclusive os dias sem movimento: é assim que o mês passa a contar como
  importado. O mesmo arquivo não é importado duas vezes, e arquivos com períodos sobrepostos não duplicam movimentos.
- "Meses" mostra quais meses estão cobertos. "Conciliação" lista o que não confere entre o PagBank e as vendas; confira
  cada item e use "Marcar como conferida", com uma nota. Nada ali altera pedidos ou vendas.
- O PagBank entrega o extrato no dia seguinte; por isso o mês em curso conta como coberto até o dia anterior.
- Como decidido, os primeiros arquivos reais serão validados quando houver vendas efetivas.

## 9. Visão geral

- Quadro de despesas (vencidas, a vencer em 7 dias, previstas, documentos pendentes) e de cópia de segurança.
- Painel de indicadores, por mês ou por ano: faturamento por competência, recebimentos, contas a receber, taxas do
  PagBank, valores líquidos, despesas, impostos provisionados, apurados e pagos, resultado gerencial, saldo disponível,
  saldo a reembolsar à sócia, contas a pagar e documentos pendentes. Cada indicador mostra se está calculado,
  incompleto ou pendente, e por quê.
- Fluxo de caixa realizado (por data de disponibilização ou pagamento) e projetado (contas a pagar, valores a receber
  do PagBank e impostos a vencer).

## 10. Fechamento

- Fechamento mensal em 12 etapas. Etapas 1 a 7: fechamento financeiro (receitas, conciliação do PagBank, taxas,
  despesas, documentos, notas fiscais, movimentações da sócia). Etapas 8 a 11: obrigações tributárias da competência,
  que se concluem no mês seguinte e não impedem o fechamento financeiro. Etapa 12: exportação.
- As etapas automáticas mostram o que falta; as etapas de confirmação pedem o seu clique ("Confirmo…"). Em "Conferência
  do saldo", informe o saldo bancário para conferir com o saldo calculado.
- "Fechar o mês" fica disponível quando as etapas 1 a 7 estão concluídas ou não aplicáveis. Depois de fechado, as
  movimentações do mês só mudam com "Reabrir", que pede o motivo.
- Fechamento anual: "Fechar o ano" exige todos os meses fechados e a DEFIS registrada.

## 11. Exportar (pacote para a contabilidade)

- Escolha o período (um mês, intervalo de competências, intervalo de datas ou ano), as pastas (01 Receitas e vendas,
  02 Despesas, 03 Notas fiscais, 04 PagBank, 05 Tributos, 06 Movimentações da sócia, 07 Fechamento financeiro) e o
  formato (Excel ou CSV).
- "Preparar o pacote" mostra o nome, a versão, a quantidade de relatórios e arquivos e as pendências. As pendências não
  impedem a geração; saem listadas na pasta 07.
- "Gerar e salvar o pacote": escolha a pasta do computador onde o pacote será gravado. Pacotes grandes são divididos em
  partes numeradas. A "Lista de conferência" dentro do pacote registra cada arquivo.
- "Baixar só as planilhas" gera um ZIP pequeno, sem os arquivos originais e sem nova versão.
- "Histórico de pacotes" lista todas as versões geradas.

## Rotina mensal sugerida

1. Ao longo do mês: registrar despesas e enviar os documentos.
2. No início do mês seguinte: importar os extratos do PagBank do mês e conferir a Conciliação.
3. Concluir as etapas 1 a 7 do fechamento e fechar o mês.
4. Quando o PGDAS-D e o DAS saírem: registrar em Tributos (etapas 8 a 11).
5. Gerar o pacote do mês em Exportar e enviá-lo à contabilidade.
