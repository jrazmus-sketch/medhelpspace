// Revalida Plus — what the student is told around the passage between the two editions
// (Karina 2026-11-25 §9). Pure: the home page, Meu Plano and the tests share these sentences.

/** Days the "your preparation now aims at the second edition" notice stays after the passage. */
export const PASSAGE_NOTICE_DAYS = 30;

/** Is the after-passage notice due? Only for a Plus membership, for PASSAGE_NOTICE_DAYS. */
export function passageNoticeActive(
  isPlus: boolean,
  rolledOverAt: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (!isPlus || !rolledOverAt) return false;
  const at = Date.parse(rolledOverAt);
  if (Number.isNaN(at)) return false;
  return nowMs >= at && nowMs - at < PASSAGE_NOTICE_DAYS * 86_400_000;
}

/** After the passage. `editionName` is the turma the student is on now ("Revalida 2028.1"). */
export function passageNotice(editionName: string): string {
  return (
    `Sua preparação agora está direcionada ao ${editionName}. ` +
    "Todo o seu histórico, progresso e desempenho foram preservados, e o Meu Plano passou a considerar a data da nova prova."
  );
}

/**
 * After the exam day, while the student still has access. With `nextEditionName` (a Plus student
 * waiting for the passage) it says where the preparation continues; without it (a single-edition
 * student in the extra days) it only says the plan programmes nothing more.
 */
export function examHeldNotice(nextEditionName: string | null): string {
  const base = "A prova desta edição já foi realizada. O Meu Plano não programa novas atividades para ela, e os materiais continuam disponíveis durante o seu período de acesso.";
  return nextEditionName
    ? `${base} Sua preparação continua para o ${nextEditionName}: quando o acesso desta edição for encerrado, o Meu Plano passará a programar os seus estudos até a nova prova, com todo o seu histórico preservado.`
    : base;
}
