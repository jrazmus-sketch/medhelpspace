// The site's own CDN, for comparing a document's image or audio with the published one byte for byte. Published
// content is on the public zone; BUNNY_CDN_BASE is the same zone in production and the stand-in zone in the test
// environment (where content published by a test lives). Only these origins are ever fetched.
export const PUBLIC_CDN_ORIGIN = "https://medhelpspace.b-cdn.net";

export function isOwnCdnUrl(url: string, configuredBase: string | undefined = process.env.BUNNY_CDN_BASE): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    if (u.origin === PUBLIC_CDN_ORIGIN) return true;
    return !!configuredBase && u.origin === new URL(configuredBase.replace(/\/$/, "")).origin;
  } catch {
    return false;
  }
}
