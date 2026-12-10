// Server only (reads the request headers); no "server-only" import so the Server Action modules stay loadable in
// the node test runner, like the rest of actions/.
import { headers } from "next/headers";
import { PREVIEW_HEADER } from "./shared";

/**
 * True when this request comes from the content preview (/app/previa-conteudo/...): the page itself and every
 * Server Action posted from it (an action posts to the URL of the page it runs on). The proxy sets the header for
 * those paths and strips any copy a browser sends on other paths, so it cannot be forged to switch writes off for
 * a real page — and forging it on the preview path only blocks the sender's own writes.
 *
 * Every write of a student record (completion, audio position, review, answer, plan, statistics) returns early
 * when this is true (Karina 2026-12-10, condition 3: the isolation is enforced on the server too).
 */
export async function isPreviewRequest(): Promise<boolean> {
  try {
    return (await headers()).get(PREVIEW_HEADER) === "1";
  } catch {
    return false; // outside a request (scripts, tests)
  }
}
