import { memo, useEffect, useRef, useState } from "react";
import { noAutofill } from "../lib/noAutofill";
import type { FormEvent } from "react";
import { buildPrompt } from "../game/prompt";
import { useFitText } from "../hooks/useFitText";
import { useFitLine } from "../hooks/useFitLine";
import { resultWord, rightWord } from "../game/results";
import { slotTexts } from "../game/slot";
import { Slot } from "./Slot";
import type { QuestionResult } from "../game/results";
import { en } from "../i18n/en";
import type { QuizQuestion } from "../types/question";

const KEYS = ["1", "2", "3", "4"];

/** One answer button. Its word stays on one line and shrinks to fit (guide section 6); "tried" = a wrong pick while the game waits for the right answer. */
const Option = memo(function Option({ text, keyLabel, state, disabled, onPick }: { text: string; keyLabel: string; state: string | undefined; disabled: boolean; onPick: () => void }) {
  const fit = useFitLine<HTMLSpanElement>(text);
  return (
    <button type="button" className="opt" data-state={state} disabled={disabled} onClick={onPick}>
      <span className="opt-key" aria-hidden="true">{keyLabel}</span>
      <span className="opt-text" ref={fit}>{text}</span>
      {state === "tried" && <span className="sr-only"> ({en.game.triedLabel})</span>}
    </button>
  );
});

interface Props {
  question: QuizQuestion;
  /** All questions of the same lyric line (including this one). */
  siblings: readonly QuizQuestion[];
  results: ReadonlyMap<number, QuestionResult>;
  index: number;
  total: number;
  onAnswer: (optionId: number) => void;
  /** Phone layout: no big sentence (the lyric window carries the line); only the answers. */
  answersOnly?: boolean;
  /** Typing mode: a text field instead of four options. */
  typing?: boolean;
  onSubmit?: (text: string) => void;
  /** Wait for the right answer: the options already picked wrong for this question (red, out of play) while it waits for the right one. */
  tried?: readonly number[];
  /** Wait for the right answer: a wrong answer was just given (true for the 360 ms of the shake); the typing field shakes and selects its text. */
  missed?: boolean;
}

export const Question = memo(function Question({ question: q, siblings, results, index, total, onAnswer, answersOnly = false, typing = false, onSubmit, tried, missed = false }: Props) {
  const result = results.get(q.id);
  const shown = resultWord(q, result);
  // an answer the server has not judged yet looks like an open blank (no chosen word in the plain colour that would then change)
  const judged = shown && shown.ok !== undefined ? shown : null;
  const state = judged ? judged.match === "partial" ? "partial" : judged.ok ? "correct" : "wrong" : "open";
  // multiple choice shows the (wrong) word that was picked; typing always shows the word that was asked
  const wrongWord = !typing && result && result.correct === false ? q.options.find((o) => o.id === result.selectedOptionId)?.text : undefined;
  const parts = buildPrompt(q, siblings, (s) => rightWord(s, results.get(s.id)));
  const blanksInLine = siblings.length;
  const promptRef = useFitText<HTMLHeadingElement>(JSON.stringify([q.id, state, wrongWord, shown?.word, parts]));
  const reveal = shown?.ok === true ? en.game.correct : shown?.match === "partial" ? en.game.almost(shown.word) : shown?.ok === false ? en.game.wrong(shown.word) : "";

  return (
    <section className="prompt-wrap" aria-labelledby={answersOnly ? undefined : "prompt"} aria-label={answersOnly ? "Answers" : undefined}>
      {!answersOnly && (
        <>
          <div className="prompt-bar">
            <p className="prompt-count">
              {en.game.question(index + 1, total)}
              {blanksInLine > 1 && ` · ${en.game.blankOf(q.blankIndex + 1, blanksInLine)}`}
            </p>
          </div>
          <h2 className="prompt" id="prompt" ref={promptRef}>
            {parts.map((p, i) => {
              if (p.kind === "text") return <span key={i}>{p.text}</span>;
              const owner = siblings.find((s) => s.blankIndex === p.index) ?? q;
              if (p.state === "active") {
                const word = state === "wrong" && !typing ? wrongWord : judged?.word;
                return (
                  <Slot key={i} className="blank" sizes={slotTexts(q.options, word)} data-state={state} data-active="true">
                    {word ?? " "}
                  </Slot>
                );
              }
              return (
                <Slot key={i} className="blank" sizes={slotTexts(owner.options, p.state === "filled" ? p.word : undefined)} data-state={p.state === "filled" ? "filled" : "sibling"}>
                  {p.state === "filled" ? p.word : " "}
                </Slot>
              );
            })}
          </h2>
          <p className="reveal" data-ok={shown?.match === "partial" ? "partial" : shown?.ok} aria-live="polite">{reveal}</p>
        </>
      )}
      {typing ? (
        <TypedAnswer key={q.id} result={result} state={state} reveal={answersOnly ? reveal : ""} missed={missed} onSubmit={(t) => onSubmit?.(t)} />
      ) : (
        <ul className="options" aria-label="Answers">
          {q.options.map((o, i) => {
            let s: string | undefined;
            if (result) {
              // not judged yet; with Wait for the right answer (tries are kept) the others keep their look, so a wrong pick does not make them flicker back
              if (result.correct === undefined) s = o.id === result.selectedOptionId ? (tried?.length ? "pending" : undefined) : tried?.length ? undefined : "dim";
              else if (o.id === result.correctOptionId) s = "correct";
              else if (o.id === result.selectedOptionId || tried?.includes(o.id)) s = "wrong";
              else s = "dim";
            } else if (tried?.includes(o.id)) s = "tried";
            return (
              <li key={o.id}>
                <Option text={o.text} keyLabel={KEYS[i]!} state={s} disabled={!!result || s === "tried"} onPick={() => onAnswer(o.id)} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
});

/**
 * The typing mode's answer box: one field and a Check button; Enter submits. It takes the focus for each new question. With Wait for the
 * right answer a wrong word unlocks it again (`result` goes away): it shakes and its text is selected, to be typed over.
 */
function TypedAnswer({ result, state, reveal, missed, onSubmit }: { result: QuestionResult | undefined; state: string; reveal: string; missed: boolean; onSubmit: (text: string) => void }) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!result) input.current?.focus({ preventScroll: true }); }, [result]); // (the browser must not scroll the page to the field: the screen is fitted instead)
  useEffect(() => { if (missed && !result) input.current?.select(); }, [missed, result]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!result && text.trim()) onSubmit(text.trim());
  };
  return (
    <form className="typing" data-state={state} data-flash={missed && !result} onSubmit={submit} autoComplete="off">
      {/* a one-row textarea, not an input: Android keyboards offer their "Autofill with Google" strip (passwords, cards,
          addresses) above every <input type="text"> and ignore autocomplete="off", but not above a textarea */}
      <textarea
        ref={input} rows={1} wrap="off" value={result ? (result.typed ?? "") : text} onChange={(e) => setText(e.target.value.replace(/[\r\n]+/g, ""))} disabled={!!result}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
        placeholder={en.game.typeHere} aria-label={en.game.typeLabel} {...noAutofill("word-answer")} inputMode="text" enterKeyHint="send" maxLength={100}
      />
      {reveal && <span className="typing-result" role="status">{reveal}</span>}
      <button type="submit" className="btn" disabled={!!result || !text.trim()}>{en.game.check}</button>
    </form>
  );
}
