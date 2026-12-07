const limiter = rateLimit({ windowMs: 60_000, max: 30 });

export async function POST(request: Request) {
  await limiter.limit(request);
  const result = await client.chat.completions.create(
    { model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }], max_completion_tokens: 200 },
    { timeout: 10_000 },
  );
  return Response.json(result);
}
