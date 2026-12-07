export async function responsesUnbounded() {
  return client.responses.create({
    model: "gpt-4o-mini",
    input: "Summarize the release notes",
  });
}

export async function responsesCapped() {
  return client.responses.create(
    { model: "gpt-4o-mini", input: "hi", max_output_tokens: 200 },
    { timeout: 1_000 },
  );
}

export async function responsesCapOnly() {
  return client.responses.create({
    model: "gpt-4o-mini",
    input: "hi",
    max_output_tokens: 200,
  });
}
