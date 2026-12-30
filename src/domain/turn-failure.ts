/** Why a message got no proper answer. */
export const FailureReason = {
  Safeguard: "safeguard",
  /** The turn waits in Orca for an answer about the safeguard. */
  SafeguardQuestion: "safeguard-question",
  Error: "error",
  Stopped: "stopped",
  Unknown: "unknown",
} as const;
export type FailureReason = (typeof FailureReason)[keyof typeof FailureReason];

/** The reasons an error text can tell. */
export type ErrorReason = Exclude<FailureReason, typeof FailureReason.SafeguardQuestion | typeof FailureReason.Stopped>;

const SAFEGUARD = /safeguards flagged|\[cyber\]|model_refusal|violates? our usage policy/i;
const API_ERROR = /\bAPI Error\b|overloaded|rate.?limit|time(d)?[ -]?out|ECONN|network error/i;

/** Tell the reason from the error text the chat shows. Pure function. */
export function classifyError(text: string): ErrorReason {
  if (SAFEGUARD.test(text)) return FailureReason.Safeguard;
  return API_ERROR.test(text) ? FailureReason.Error : FailureReason.Unknown;
}

const RETRY = "もう一度試すには、同じ内容をもう一度送ってください。";

/** The notice posted to Discord. It never contains the error text itself. */
export function failureNotice(reason: FailureReason): string {
  if (reason === FailureReason.SafeguardQuestion) {
    return "⚠️ いまの処理が途中で止まっています（理由: セーフガードに弾かれ、Orca側で確認待ち）。Orcaのチャットで確認に答えると再開します。";
  }
  const why = {
    [FailureReason.Safeguard]: "（理由: セーフガードに弾かれた可能性）",
    [FailureReason.Error]: "（理由: APIエラーまたはタイムアウト）",
    [FailureReason.Stopped]: "（理由: 途中で停止された）",
    [FailureReason.Unknown]: "",
  }[reason];
  return `⚠️ いまの処理が最後まで完了しませんでした${why}。${RETRY}`;
}

/** Messages that share a turn see it end at the same moment, give or take one wait. */
export const SHARED_TURN_MS = 15_000;

/** Keeps one failed turn that took several messages of a channel to a single notice there. */
export class NoticeLimiter {
  private last = new Map<string, { at: number; shared: boolean }>();

  /** False if the failure was already announced in this channel. `shared`: the turn took other messages too. */
  claim(channelId: string, shared: boolean, now: number): boolean {
    const last = this.last.get(channelId);
    if (last && (shared || last.shared) && now - last.at < SHARED_TURN_MS) return false;
    this.last.set(channelId, { at: now, shared });
    return true;
  }
}
