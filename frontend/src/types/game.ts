export type GameMode = "choice" | "typing";

// Mirrors the backend GameOut (app/schemas/game.py).
export interface OptionDto {
  id: number;
  text: string;
}

export type Match = "full" | "partial" | "none";

export interface AnswerDto {
  selected_option_id: number | null; // null in typing mode
  correct: boolean; // a full match in typing mode
  correct_option_id: number | null;
  answered_at: string;
  typed_text?: string | null;
  match?: Match | null;
  word?: string | null;
}

export interface QuestionDto {
  id: number;
  line_id: number;
  blank_index: number;
  sequence: number;
  audio_start: number | null;
  audio_end: number | null;
  recovery_start: number | null;
  question_text: string;
  text: string | null;
  word?: string | null; // the asked word, revealed once answered
  check?: string | null; // typing mode: fingerprint of the word (matching.ts wordCheck)
  options: OptionDto[];
  answer: AnswerDto | null;
}

export interface GameDto {
  public_id: string;
  song_id: number;
  song_title: string;
  song_artist: string;
  song_duration: number;
  sample_rate: number | null; // of the audio file (Hz)
  youtube_id?: string | null; // played by YouTube's player instead of a file
  language: string;
  difficulty: string;
  mode: GameMode;
  synced: boolean;
  lyrics_offset: number;
  started_at: string;
  finished_at: string | null;
  progress: Progress;
  questions: QuestionDto[];
  lines: LineDto[];
}

export interface Progress {
  answered: number;
  total: number;
  score: number; // points
  correct: number;
  streak: number;
  multiplier: number;
  best_multiplier: number;
}

/** Every lyric line of the song. Lines that carry a question have no text (it would give the answer away). */
export interface LineDto {
  line_id: number;
  sequence: number;
  audio_start: number | null;
  audio_end: number | null;
  text: string | null;
}
