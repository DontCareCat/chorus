import { deviceChoice } from "./useDeviceChoice";
import type { GameMode } from "../types/game";

const store = deviceChoice<GameMode>("chorus-answer-by", (raw) => (raw === "typing" ? "typing" : "choice"), (v) => v);

/** Settings > Playing > Answer by: the mode a song's play options and the queue start with. Choosing by default, kept on this device. */
export function useAnswerBy(): { mode: GameMode; setMode: (v: GameMode) => void } {
  return { mode: store.use(), setMode: store.set };
}
export const answerBy = (): GameMode => store.get();
