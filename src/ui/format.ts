/** Formats de l'interface de suivi (français), et échappement HTML. */

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Texte sûr dans du HTML (contenu ou valeur d'attribut entre guillemets). */
export function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** Texte du moteur (markdown léger) : échappé, avec le code en ligne `…` rendu en <code>. */
export function inline(text: string): string {
  return esc(text).replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

/** « 52 s », « 6 min 40 », « 1 h 34 ». */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) {
    const rest = s % 60;
    return m < 10 && rest > 0 ? `${m} min ${String(rest).padStart(2, "0")}` : `${m} min`;
  }
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest > 0 ? `${h} h ${String(rest).padStart(2, "0")}` : `${h} h`;
}

/** « 3,41 $ » ; vide si aucun coût n'a été relevé. */
export function cost(usd: number): string {
  if (usd <= 0) return "";
  return `${usd.toFixed(2).replace(".", ",")} $`;
}

/** Heure locale « 09:12 » si c'est aujourd'hui, sinon « 12 déc. 09:12 ». Le client la remplace par un temps relatif. */
export function clock(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? hm : `${d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })} ${hm}`;
}

/** Élément `<time>` dont le client tient le texte à jour (« il y a 3 min »). */
export function ago(iso: string, now: Date): string {
  return `<time datetime="${esc(iso)}" data-ago>${esc(clock(iso, now))}</time>`;
}

/** « 1 critère », « 3 critères ». */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n > 1 ? many : one}`;
}
