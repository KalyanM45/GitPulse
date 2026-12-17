/**
 * GitHub display names are free text, set by their owners. A follower's name is
 * shown on this person's own dashboard, so a slur in it would sit on their screen
 * (and in their screenshots). A name that matches the list below is not shown;
 * the login, which GitHub restricts to letters, digits and dashes, takes its place.
 *
 * Kept small on purpose: slurs and the strongest profanity only. Every word is
 * matched as a whole word (or its plural) after common disguises are undone (case,
 * accents, l33t digits, repeated letters, dots or spaces between letters), so ordinary
 * names that happen to contain the letters are left alone.
 */

const BLOCKED = [
  // Slurs (racial, ethnic, homophobic, ableist)
  "nigger", "nigga", "chink", "gook", "spic", "kike", "wetback", "raghead",
  "towelhead", "paki", "faggot", "fag", "dyke", "tranny", "retard", "retarded",
  // Strongest profanity
  "fuck", "fucker", "fucking", "motherfucker", "cunt", "whore", "slut", "bitch", "rapist",
  "nazi", "hitler",
];

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "@": "a", "$": "s", "!": "i" };

const blocked = new Set(BLOCKED);

/** Lower-cased words of a name, with accents and l33t digits undone. */
function words(name: string): string[] {
  const plain = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[0-9@$!]/g, (c) => LEET[c] ?? c);
  return plain.split(/[^a-z]+/).filter(Boolean);
}

/** A word, and the word with its repeated letters cut to one and to two
 * ("fuuuck" → "fuck"). Only runs the word has are cut, so a real word that
 * spells a blocked one minus a letter ("Niger") is not caught. */
function isBlocked(word: string): boolean {
  const forms = [word, word.replace(/(.)\1+/g, "$1"), word.replace(/(.)\1+/g, "$1$1")];
  // Plurals ("...s", "...z", "...es") count as the word itself.
  return forms.some((w) => blocked.has(w) || blocked.has(w.replace(/(es|s|z)$/, "")) || blocked.has(w.replace(/[sz]$/, "")));
}

export function isOffensiveName(name: string | null | undefined): boolean {
  if (!name) return false;
  const ws = words(name);
  if (ws.some(isBlocked)) return true;
  // Letters spread out ("f u c k", "n.i.g.g.e.r"): join each run of single letters.
  const joined: string[] = [];
  let run = "";
  for (const w of ws) {
    if (w.length === 1) run += w;
    else {
      if (run.length > 1) joined.push(run);
      run = "";
    }
  }
  if (run.length > 1) joined.push(run);
  return joined.some(isBlocked);
}

/** The name to show for a GitHub user: their display name, unless it is offensive. */
export function safeDisplayName(name: string | null | undefined): string {
  return name && !isOffensiveName(name) ? name : "";
}
