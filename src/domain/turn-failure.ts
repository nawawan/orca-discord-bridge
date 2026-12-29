/** Why a message got no proper answer. "safeguard-question" = the turn waits in Orca for an answer about it. */
export type FailureReason = "safeguard" | "safeguard-question" | "error" | "stopped" | "unknown";

const SAFEGUARD = /safeguards flagged|\[cyber\]|model_refusal|violates? our usage policy/i;
const API_ERROR = /\bAPI Error\b|overloaded|rate.?limit|time(d)?[ -]?out|ECONN|network error/i;

/** Tell the reason from the error text the chat shows. Pure function. */
export function classifyError(text: string): "safeguard" | "error" | "unknown" {
  if (SAFEGUARD.test(text)) return "safeguard";
  return API_ERROR.test(text) ? "error" : "unknown";
}

const RETRY = "もう一度試すには、同じ内容をもう一度送ってください。";

/** The notice posted to Discord. It never contains the error text itself. */
export function failureNotice(reason: FailureReason): string {
  if (reason === "safeguard-question") {
    return "⚠️ いまの処理が途中で止まっています（理由: セーフガードに弾かれ、Orca側で確認待ち）。Orcaのチャットで確認に答えると再開します。";
  }
  const why = {
    safeguard: "（理由: セーフガードに弾かれた可能性）",
    error: "（理由: APIエラーまたはタイムアウト）",
    stopped: "（理由: 途中で停止された）",
    unknown: "",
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
