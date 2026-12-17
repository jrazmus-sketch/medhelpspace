// Financeiro v3: maps the database's own refusals (raised by triggers and checks, plan v3 item 18: "verificado no
// servidor e no banco") to the error codes the screens translate. Anything unknown stays "save_failed".

const CODES: [RegExp, string][] = [
  [/FIN_MES_FECHADO/, "month_closed"],
  [/FIN_DESPESA_REEMBOLSADA/, "expense_reimbursed"],
  [/FIN_REEMBOLSO_VINCULADO/, "has_allocations"],
  [/FIN_REEMBOLSO_ACIMA/, "reimbursement_above"],
  [/FIN_DESPESA_NAO_REEMBOLSAVEL/, "expense_not_reimbursable"],
  [/FIN_REEMBOLSO_INVALIDO/, "movement_not_reimbursement"],
  [/FIN_NAO_ENCONTRADO/, "not_found"],
  [/FIN_FECHAMENTO_ESTADO/, "closing_state"],
  [/FIN_PAGBANK_ARQUIVO_REPETIDO/, "file_already_imported"],
  [/FIN_PAGBANK_FORA_DO_PERIODO/, "pagbank_outside_period"],
  [/FIN_FECHAMENTO_DIRETO/, "closing_state"],
  [/duplicate key/i, "duplicate"],
];

export function dbError(error: { message?: string } | null | undefined): string {
  const m = error?.message ?? "";
  for (const [re, code] of CODES) if (re.test(m)) return code;
  return "save_failed";
}
