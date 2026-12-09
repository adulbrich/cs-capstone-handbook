/*!
 * The word lists below are SCOWL, copyright Kevin Atkinson; the full
 * copyright notice ships beside the tool, at
 * /vendor/wordlist-english@<version>/Copyright.txt. Permission to use,
 * copy, modify, distribute and sell these word lists, the associated
 * scripts, the output created from the scripts, and its documentation for
 * any purpose is hereby granted without fee, provided that the above
 * copyright notice appears in all copies and that both that copyright
 * notice and this permission notice appear in supporting documentation.
 * Kevin Atkinson makes no representations about the suitability of this
 * array for any purpose. It is provided "as is" without express or implied
 * warranty.
 */
// The English words a typo match must not be (#738): SCOWL levels 10 to 50
// of the English and American lists, loaded when the tool needs them.

import { plainFold } from "../../../lib/tools/redact-match.mjs";

/** The words, lowercase, accents folded, as one Set. */
export async function loadDictionary() {
  const lists = await Promise.all([
    import("wordlist-english/english-words-10.json"),
    import("wordlist-english/english-words-20.json"),
    import("wordlist-english/english-words-35.json"),
    import("wordlist-english/english-words-40.json"),
    import("wordlist-english/english-words-50.json"),
    import("wordlist-english/american-words-10.json"),
    import("wordlist-english/american-words-20.json"),
    import("wordlist-english/american-words-35.json"),
    import("wordlist-english/american-words-40.json"),
    import("wordlist-english/american-words-50.json"),
  ]);
  const words = new Set();
  for (const { default: list } of lists) {
    for (const word of list) {
      words.add(plainFold(word));
    }
  }
  return words;
}
