export async function unbounded(prompt: string) {
  return client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: prompt }],
  });
}

export async function bounded(prompt: string) {
  const body = {
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: prompt }],
    max_completion_tokens: 500,
  };
  const options = { timeout: 10_000 };
  return client.chat.completions.create(body, options);
}

export async function capOnly(prompt: string) {
  return client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: prompt }],
    max_tokens: 300,
  });
}

export async function timeoutOnly(prompt: string) {
  return client.chat.completions.create(
    { model: "gpt-4o-mini", messages: [{ role: "user", content: prompt }] },
    { timeout: 5_000 },
  );
}

export async function abortable(prompt: string) {
  return client.chat.completions.create(
    {
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      max_completion_tokens: 200,
    },
    { signal: controller.signal },
  );
}
