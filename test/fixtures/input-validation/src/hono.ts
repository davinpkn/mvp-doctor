import { Hono } from "hono";

const app = new Hono();

app.put("/notes", handler);

async function handler(c: Context) {
  const input = await c.req.json();
  await saveNote(input);
  return c.json({ ok: true });
}
