// R1 (Karina 2026-11-12): a Meu Plano topic is a set of ORIGINAL Revalida questions,
// not a section. A section (Outros › Ortopedia, Urologia…) is only a visual grouping;
// one original may also be filed in two sections (two records, same question).
//
// Pure functions only — the loader lives in topic-questions-server.ts (server-only),
// so derive.ts / roadmap.ts and their tests can use these without Next's runtime.

/** One row of the `topic_question_links` view. */
export type TopicQuestionLink = {
  topic_id: number;
  exam_question_id: number;
  question_id: number;
  page_id: number;
  is_primary: boolean;
};

export type TopicQuestionIndex = {
  /** platform record (quiz_questions.id) → the original it is a copy of */
  originOfQuestion: Map<number, number>;
  /** topic → originals shown under it (primary + interface/secondary) */
  originsOfTopic: Map<number, Set<number>>;
  /** topic → originals counted for it (primary only) — the live incidence */
  primaryOriginsOfTopic: Map<number, Set<number>>;
  /** topic → the section holding most of its originals (where its link opens) */
  mainSectionOfTopic: Map<number, number>;
  /** section → topics with at least one original there */
  topicsOfSection: Map<number, Set<number>>;
  /** topic → the sections its originals are filed in */
  sectionsOfTopic: Map<number, Set<number>>;
  /** platform record → the section (page) it is filed in */
  sectionOfQuestion: Map<number, number>;
  /** original → the topics it is shown under (primary + secondary) */
  topicsOfOrigin: Map<number, Set<number>>;
  /** original → its primary topic (the one it counts for in the incidence) */
  primaryTopicOfOrigin: Map<number, number>;
  /** original → its platform records (one per section it is filed in) */
  recordsOfOrigin: Map<number, Set<number>>;
};

function addTo<K, V>(m: Map<K, Set<V>>, k: K, v: V) {
  const s = m.get(k);
  if (s) s.add(v);
  else m.set(k, new Set([v]));
}

export function buildTopicQuestionIndex(links: TopicQuestionLink[]): TopicQuestionIndex {
  const originOfQuestion = new Map<number, number>();
  const originsOfTopic = new Map<number, Set<number>>();
  const primaryOriginsOfTopic = new Map<number, Set<number>>();
  const topicsOfSection = new Map<number, Set<number>>();
  const sectionsOfTopic = new Map<number, Set<number>>();
  const sectionOfQuestion = new Map<number, number>();
  const topicsOfOrigin = new Map<number, Set<number>>();
  const primaryTopicOfOrigin = new Map<number, number>();
  const recordsOfOrigin = new Map<number, Set<number>>();
  // topic → section → originals there (to pick the main section)
  const perSection = new Map<number, Map<number, Set<number>>>();

  for (const l of links) {
    const topic = Number(l.topic_id);
    const origin = Number(l.exam_question_id);
    const page = Number(l.page_id);
    originOfQuestion.set(Number(l.question_id), origin);
    addTo(originsOfTopic, topic, origin);
    sectionOfQuestion.set(Number(l.question_id), page);
    addTo(topicsOfOrigin, origin, topic);
    addTo(recordsOfOrigin, origin, Number(l.question_id));
    if (l.is_primary) {
      addTo(primaryOriginsOfTopic, topic, origin);
      primaryTopicOfOrigin.set(origin, topic);
    }
    addTo(topicsOfSection, page, topic);
    addTo(sectionsOfTopic, topic, page);
    let bySection = perSection.get(topic);
    if (!bySection) perSection.set(topic, (bySection = new Map()));
    addTo(bySection, page, origin);
  }

  const mainSectionOfTopic = new Map<number, number>();
  for (const [topic, bySection] of perSection) {
    // Most of the topic's originals; ties → the lower page id, so it is stable.
    let best: [number, number] | null = null;
    for (const [page, origins] of bySection) {
      if (!best || origins.size > best[1] || (origins.size === best[1] && page < best[0])) {
        best = [page, origins.size];
      }
    }
    if (best) mainSectionOfTopic.set(topic, best[0]);
  }

  return {
    originOfQuestion, originsOfTopic, primaryOriginsOfTopic, mainSectionOfTopic, topicsOfSection, sectionsOfTopic,
    sectionOfQuestion, topicsOfOrigin, primaryTopicOfOrigin, recordsOfOrigin,
  };
}

/**
 * Does the topic's link need the `?tema=` filter? Only when opening its main
 * section would show something else than exactly the topic's questions: the section
 * also holds other topics' originals, or the topic has originals in other sections.
 */
export function topicNeedsFilter(index: TopicQuestionIndex, topicId: number): boolean {
  const main = index.mainSectionOfTopic.get(topicId);
  if (main == null) return false;
  const sections = index.sectionsOfTopic.get(topicId);
  if (sections && sections.size > 1) return true;
  const topicsThere = index.topicsOfSection.get(main);
  return !!topicsThere && topicsThere.size > 1;
}

type Attempt = {
  question_id?: number | null;
  /** null = an answer to an annulled question (Karina 2026-12-11): answered, neither right nor wrong. */
  is_correct: boolean | null;
  created_at: string;
  /** The Meu Plano topic the student was studying when this answer was given (quiz_attempts.study_topic_id). */
  study_topic_id?: number | null;
};
export type TopicProgress = {
  answered: number;
  correct: number;
  /** Of `answered`, the originals whose latest answer was an annulled answer (out of the accuracy). */
  unscored?: number;
  /**
   * The student BEGAN this topic by its questions: at least one answer was given while studying the
   * topic itself (see `topicBegunBy`). An original filed under two topics is answered once and counts
   * for both (`answered`), but begins only the topic it was answered in (Karina 2026-11-29).
   */
  begun: boolean;
};

/**
 * Which topic did the student begin with this answer? (Karina 2026-11-29, second round.)
 *   1. the answer RECORDS the topic being studied (opened from Meu Plano / the Roteiro, new answers
 *      only) and the question belongs to that topic → that topic, whatever section the record is in;
 *   2. the original belongs to one topic → that topic;
 *   3. the original has a copy of its own in each topic's section, and the copy answered is filed
 *      in the section of exactly one of its topics → that topic (Atenção Básica's copy starts
 *      Atenção Básica, never Câncer de Colorretal);
 *   4. otherwise the origin is NOT known — an answer without a recorded topic to a question that
 *      has ONE record for all its topics (the same record is what every one of them shows), or to
 *      a copy filed in none of their sections → NO topic is begun.
 *      Nothing is invented: the answer still counts for the progress of every topic it belongs to,
 *      and each of those topics is begun by its other answers, or by the next answer given in it.
 * Never more than one topic: a shared answer cannot begin two topics. A question answered outside
 * the Questões sections (mini simulados, Simulados 100Q) is no record of any topic and begins none.
 */
export function topicBegunBy(index: TopicQuestionIndex, questionId: number, studyTopicId?: number | null): number | null {
  const origin = index.originOfQuestion.get(questionId);
  if (origin == null) return null;
  const topics = index.topicsOfOrigin.get(origin);
  if (!topics || topics.size === 0) return null;
  if (studyTopicId != null && topics.has(Number(studyTopicId))) return Number(studyTopicId);
  if (topics.size === 1) return [...topics][0];
  // One record for several topics: where it is filed says nothing about which topic was open.
  if ((index.recordsOfOrigin.get(origin)?.size ?? 0) < 2) return null;
  const section = index.sectionOfQuestion.get(questionId);
  const home = [...topics].filter((t) => section != null && index.mainSectionOfTopic.get(t) === section);
  if (home.length === 1) return home[0];
  return null;
}

/** Is this record one whose topic cannot be told without the recorded study topic (rule 4 above)? */
export function recordNeedsStudyTopic(index: TopicQuestionIndex, questionId: number): boolean {
  const origin = index.originOfQuestion.get(questionId);
  if (origin == null) return false;
  return (index.topicsOfOrigin.get(origin)?.size ?? 0) > 1 && topicBegunBy(index, questionId) == null;
}

/**
 * Per-topic progress over ORIGINAL questions, each judged by its LATEST attempt on
 * ANY of its copies (answering 2024.1 Q97 in Coluna or in the CG copy is the same
 * question). Same latest-attempt + tie-toward-wrong rules as buildPageProgress.
 *
 * The denominator is NOT here: it is the topic's current number of originals, so
 * when new questions are added (4 → 8) the student keeps the 4 answers and the
 * topic reads "4 de 8" — it is no longer "dominado" until the new ones are answered.
 */
export function buildTopicProgress(
  attempts: Attempt[],
  index: TopicQuestionIndex,
): Map<number, TopicProgress> {
  const latest = new Map<number, { correct: boolean | null; at: string }>(); // origin → verdict
  for (const a of attempts) {
    if (a.question_id == null) continue;
    const origin = index.originOfQuestion.get(Number(a.question_id));
    if (origin == null) continue;
    const prev = latest.get(origin);
    if (!prev || a.created_at > prev.at) {
      latest.set(origin, { correct: a.is_correct, at: a.created_at });
    } else if (a.created_at === prev.at && prev.correct !== false && a.is_correct === false) {
      latest.set(origin, { correct: false, at: a.created_at });
    }
  }
  // The topics the student began: at most one per answer (see topicBegunBy).
  const begun = new Set<number>();
  for (const a of attempts) {
    if (a.question_id == null) continue;
    const t = topicBegunBy(index, Number(a.question_id), a.study_topic_id);
    if (t != null) begun.add(t);
  }
  const out = new Map<number, TopicProgress>();
  for (const [topic, origins] of index.originsOfTopic) {
    let answered = 0;
    let correct = 0;
    let unscored = 0;
    for (const o of origins) {
      const v = latest.get(o);
      if (!v) continue;
      answered++;
      if (v.correct === true) correct++;
      else if (v.correct === null) unscored++;
    }
    if (answered > 0) out.set(topic, { answered, correct, ...(unscored > 0 ? { unscored } : {}), begun: begun.has(topic) });
  }
  return out;
}

/** The link of a topic's questions (`?tema=` or `?estudo=`), or null when the index has none. */
export function topicQuizHref(
  index: TopicQuestionIndex,
  topic: { id: number; slug: string },
  pageById: Map<number, { slug: string; specialty_id: number | null }>,
  specialtySlugById: Map<number, string>,
  fallbackSpecialtySlug: string,
): { href: string; pageId: number } | null {
  const main = index.mainSectionOfTopic.get(topic.id);
  if (main == null) return null;
  const page = pageById.get(main);
  if (!page) return null;
  const spec = (page.specialty_id != null && specialtySlugById.get(page.specialty_id)) || fallbackSpecialtySlug;
  const base = `/app/${spec}/${page.slug}`;
  return {
    // Either way the address says which topic is being studied, so that each answer can record it
    // (quiz_attempts.study_topic_id): `?tema=` shows only the topic's questions, `?estudo=` opens
    // the whole section exactly as before and only carries the topic.
    href: `${base}?${topicNeedsFilter(index, topic.id) ? "tema" : "estudo"}=${encodeURIComponent(topic.slug)}`,
    pageId: main,
  };
}
