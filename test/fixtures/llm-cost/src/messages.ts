export async function messagesUnbounded() {
  return client.messages.create({
    model: "claude-3-5-sonnet-latest",
    messages: [{ role: "user", content: "hi" }],
  });
}

export async function messagesBounded() {
  return client.messages.create({
    model: "claude-3-5-sonnet-latest",
    max_tokens: 400,
    messages: [{ role: "user", content: "hi" }],
  });
}
