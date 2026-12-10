/** Keeping punctuation with its word: a missing word's gap and a word in a fallback font are boxes of their own, so a line could wrap
 *  between the box and its comma and put the punctuation alone on the next line (design guide section 16). */

const OPENING = /^[\p{Ps}\p{Pi}"'¿¡„‚]/u;

/** A mark written with a space before it ("mot ?", "a — b") must not start a line either: the space becomes a non-breaking one. */
export const tieMarks = (text: string): string => text.replace(/ +(?=[^\p{L}\p{M}\p{N}\s\p{Ps}\p{Pi}"'¿¡„‚]+(?: |$))/gu, " ");

/** The text between words, split at the spaces a line may break at. */
export const splitSpaces = (text: string): string[] => text.split(/([ \t\r\n]+)/).filter(Boolean);

export type AtomKind = "box" | "word" | "mark" | "space";

export const markKind = (text: string): AtomKind => (/^[ \t\r\n]+$/.test(text) ? "space" : "mark");

/** Indices of the pieces of a line, grouped: a group of more than one may not wrap inside. Only boxes need holding (plain text never breaks there). */
export function glueGroups(atoms: readonly { kind: AtomKind; text?: string }[]): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i]!;
    if (a.kind === "box") {
      const group: number[] = [];
      const prev = groups[groups.length - 1];
      if (prev?.length === 1 && atoms[prev[0]!]!.kind === "mark") group.push(...groups.pop()!);
      group.push(i);
      // marks that close the box go with it; an opening one before the next word does not
      while (atoms[i + 1]?.kind === "mark" && !(OPENING.test(atoms[i + 1]!.text ?? "") && (atoms[i + 2]?.kind === "box" || atoms[i + 2]?.kind === "word"))) group.push(++i);
      groups.push(group);
    } else groups.push([i]);
  }
  return groups;
}
