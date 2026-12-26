/** The settings this layer reads: the matching part of the bridge config. */
export type OrcaConfig = {
  orca: {
    bot: string;
    chat: string | null;
    method: "orchestration" | "agent";
    from: string | null;
    messageType: "handoff" | "question";
    bin: string;
    timeoutSeconds: number;
  };
};
