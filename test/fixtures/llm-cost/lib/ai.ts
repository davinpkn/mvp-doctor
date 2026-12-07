const completionOptions = {
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "hi" }],
  max_completion_tokens: 100,
};

export async function summarize() {
  return client.chat.completions.create(completionOptions, { timeout: 5_000 });
}
