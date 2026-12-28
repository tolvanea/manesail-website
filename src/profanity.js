// A simple profanity filter for the "Free edit" board. It stops the obvious cases, not a determined person.

// Matched at the start of a word, so that endings and compounds count too ("vittu" → "vittumainen").
const STARTS = [
  // Finnish (written without dots: ä → a, ö → o)
  "vittu", "vitut", "vitun", "vituiks", "perkele", "saatana", "paska", "kusipa", "huora", "mulkku", "kyrpa",
  "pillu", "runkkari", "runkkaa", "neekeri", "ryssa", "hintti", "nussi",
  // English
  "shit", "cunt", "bitch", "nigger", "nigga", "faggot", "asshole", "arsehole", "pussy", "pussies", "whore", "slut",
  "wank", "twat", "retard", "porn", "motherf", "dickhead", "cocksuck", "jerkoff",
];
// Matched only as whole words, because they are also parts of harmless ones (cocktail, Dickens, grape).
const WORDS = ["ass", "asses", "dick", "dicks", "cock", "cocks", "cum", "rape", "rapist", "fag", "fags", "penis", "dildo"];

// "fuck" also matches "fuuuck" and "f*ck"
const loose = (word) => [...word].map((c) => (/[aeiou]/.test(c) ? `[${c}*]+` : `${c}+`)).join("");
const any = (words) => words.map(loose).join("|");
const PATTERN = new RegExp(
  `(?!shiitake)(?:${loose("fuck")}|(?<![a-z])(?:${any(STARTS)})|(?<![a-z])(?:${any(WORDS)})(?![a-z])|${loose("shit")}(?![a-z]))`
);

const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s", "!": "i" };

export function isProfane(text) {
  const plain = text.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").toLowerCase()
    // sh1t → shit, but leave plain numbers such as 455 alone. A "!" counts only inside a word.
    .replace(/\S+/g, (w) => (/[a-z]/.test(w) ? w.replace(/[013457@$]|!(?=[a-z])/g, (c) => LEET[c]) : w));
  // f u c k, f.u.c.k → fuck
  const joined = plain.replace(/(?<![a-z])[a-z](?:[\s._-]+[a-z](?![a-z]))+/g, (s) => s.replace(/[^a-z]/g, ""));
  return PATTERN.test(plain) || PATTERN.test(joined);
}
