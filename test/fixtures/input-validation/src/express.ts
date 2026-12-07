import express from "express";

const router = express.Router();

router.post("/orders", async (req, res) => {
  await saveOrder(req.body);
  res.json({ ok: true });
});
