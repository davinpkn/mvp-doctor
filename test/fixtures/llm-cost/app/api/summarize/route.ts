export async function POST(request: Request) {
  const prompt = await request.text();
  const result = await client.chat.completions.create(
    {
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: prompt }],
      max_completion_tokens: 200,
    },
    { timeout: 10_000 },
  );
  return Response.json(result);
}
