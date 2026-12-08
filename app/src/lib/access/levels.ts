// Access levels of an enrollment (schema-patch-60d-etapa1-acesso.sql). Pure: shared by the server reader and the tests.

export type AccessLevel = "completo" | "medhelp_60d";

export type EnrollmentAccess = {
  cohortId: number;
  level: AccessLevel;
  /** Open right now by its level's rule. */
  isOpen: boolean;
  /** Last day of access (Brasília day). 'medhelp_60d': the exam day or the administrative extension. */
  accessEndsOn: string | null;
  medhelp60UnlockDate: string | null;
  /** MedHelp 60D open for this enrollment: unlock date reached, or (60D-only) released before a postponement. */
  medhelp60Open: boolean;
  rolledOverFromCohortId: number | null;
};

export type ViewerAccess = {
  enrollments: EnrollmentAccess[];
  /** Holds an open 'completo' enrollment: the whole platform, as today. */
  full: boolean;
  /** Holds an open 'medhelp_60d' enrollment. */
  medhelp60: boolean;
  /** Only the MedHelp 60D independente (no open full enrollment). */
  medhelp60Only: boolean;
};

export function summarizeAccess(rows: EnrollmentAccess[]): ViewerAccess {
  const full = rows.some((r) => r.isOpen && r.level === "completo");
  const medhelp60 = rows.some((r) => r.isOpen && r.level === "medhelp_60d");
  return { enrollments: rows, full, medhelp60, medhelp60Only: medhelp60 && !full };
}
