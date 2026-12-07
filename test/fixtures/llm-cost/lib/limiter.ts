export const limiter = rateLimit({
  windowMs: 60_000,
  max: 30,
});
